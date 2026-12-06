import { Inject, Injectable, Logger } from "@nestjs/common";
import { sql } from "kysely";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";
import type { Locale } from "../../../libs/locale/locale.js";
import { MAIL_SENDER, type MailSender } from "../../../libs/mail/mail-message.js";
import { type SnapshotAlert, worseDirection, worstFirst } from "../domain/index-alert-rule.js";
import { indexWorsenedMail, regionsPerMail } from "../domain/index-worsened.mail.js";
import { buildUnsubscribeToken } from "../domain/unsubscribe-token.js";
import { NOTIFICATION_OPTIONS, type NotificationJobOptions, UNSUBSCRIBE_TOKEN_SECRET } from "../notification.di-tokens.js";

/** The day the daily mail limit counts: the metropolitan area's. */
export const mailDayTimeZone = "America/Mexico_City";

/** Its own advisory lock, so that two sends never both take the last mail of the day. */
const mailLimitLockSpace = 4_203_314;

/** What a send did: how many accounts were mailed, and how many the daily limit left out. */
export interface DeliveryOutcome {
  sent: number;
  overLimit: number;
}

interface NamedAlert extends SnapshotAlert {
  regionName: string;
}

interface Recipient {
  accountId: string;
  email: string;
  locale: Locale;
  subscription: { id: number; nonce: string };
  /** Null when it follows all regions. */
  regionIds: number[] | null;
}

/**
 * The second step of a check (ADR 0029): mails a snapshot's recorded alerts to the accounts
 * that follow one of its regions and have not been recorded for that snapshot yet.
 *
 * Each account's row is taken, and counted against the daily limit, before its mail goes. The
 * mail goes straight to the SMTP server rather than through the mail queue, so that the row is
 * confirmed only once the server accepted it; a refused mail deletes its row and fails the job,
 * which a retry sends again. A row taken whose mail may or may not have gone, if the process
 * stops in between, is never sent again: an account is never mailed twice for one snapshot.
 */
@Injectable()
export class NotificationDeliverer {
  private readonly logger = new Logger("Notifications");

  constructor(
    private readonly transactions: TransactionManager,
    @Inject(MAIL_SENDER) private readonly sender: MailSender,
    @Inject(UNSUBSCRIBE_TOKEN_SECRET) private readonly secret: string,
    @Inject(NOTIFICATION_OPTIONS) private readonly options: NotificationJobOptions,
  ) {}

  private get db() {
    return this.transactions.connection;
  }

  async deliver(snapshotId: number): Promise<DeliveryOutcome> {
    const check = await this.db
      .selectFrom("snapshot_alert_check as c")
      .innerJoin("phenomenon as p", "p.id", "c.phenomenon_id")
      .select(["c.phenomenon_id", "c.computed_at", "p.name", "p.status", "p.index_color_stops"])
      .where("c.snapshot_id", "=", snapshotId)
      .executeTakeFirst();
    // Archived since: its subscriptions send nothing until it is published again.
    if (!check || check.status !== "published" || check.index_color_stops === null) {
      return { sent: 0, overLimit: 0 };
    }
    const direction = worseDirection(check.index_color_stops);
    const alerts = await this.alerts(snapshotId);
    let sent = 0;
    const recipients = await this.recipients(check.phenomenon_id, snapshotId);
    for (const [index, recipient] of recipients.entries()) {
      const followed = recipient.regionIds === null ? alerts : alerts.filter((alert) => recipient.regionIds?.includes(alert.regionId));
      if (followed.length === 0) {
        continue;
      }
      const ordered = worstFirst(followed, direction);
      const listed = ordered.slice(0, regionsPerMail);
      const reserved = await this.reserve(recipient.accountId, check.phenomenon_id, snapshotId, check.computed_at, listed);
      if (reserved === "over-limit") {
        const overLimit = recipients.length - index;
        this.logger.warn(`The daily limit of ${this.options.dailyMailLimit} notification mails is reached: snapshot ${snapshotId} leaves ${overLimit} accounts without their mail.`);
        return { sent, overLimit };
      }
      if (reserved === "taken") {
        continue;
      }
      const web = this.options.webBaseUrl;
      const mail = indexWorsenedMail({
        to: recipient.email,
        locale: recipient.locale,
        phenomenonName: check.name,
        computedAt: check.computed_at,
        regions: listed.map((alert) => ({ name: alert.regionName, previousValue: alert.previousValue, newValue: alert.newValue })),
        more: ordered.length - listed.length,
        links: {
          map: `${web}/?phenomenon=${check.phenomenon_id}`,
          notifications: `${web}/notifications`,
          unsubscribe: `${web}/unsubscribe?token=${encodeURIComponent(buildUnsubscribeToken(this.secret, recipient.subscription))}`,
        },
      });
      try {
        await this.sender.send(mail);
      } catch (error) {
        // Not recorded, so a retry sends it. The address stays out of the log: it is personal data.
        await this.db.deleteFrom("notification_delivery").where("id", "=", reserved).execute();
        this.logger.error(`Sending the notification of snapshot ${snapshotId} failed: ${error instanceof Error ? error.message : String(error)}`);
        throw error;
      }
      await this.db.updateTable("notification_delivery").set({ sent_at: sql`now()` }).where("id", "=", reserved).execute();
      sent += 1;
    }
    return { sent, overLimit: 0 };
  }

  /** The snapshot's alerts, with each region's latest name. */
  private async alerts(snapshotId: number): Promise<NamedAlert[]> {
    const rows = await this.db
      .selectFrom("snapshot_alert as a")
      .select(["a.region_id", "a.previous_value", "a.new_value"])
      .select(sql<string>`(SELECT s.name FROM region_state s WHERE s.region_id = a.region_id ORDER BY s.valid_from DESC LIMIT 1)`.as("region_name"))
      .where("a.snapshot_id", "=", snapshotId)
      .execute();
    return rows.map((row) => ({ regionId: row.region_id, previousValue: row.previous_value, newValue: row.new_value, regionName: row.region_name }));
  }

  /** The accounts with an address that follow the phenomenon and were not recorded for the snapshot. */
  private async recipients(phenomenonId: number, snapshotId: number): Promise<Recipient[]> {
    const rows = await this.db
      .selectFrom("notification_subscription as sub")
      .innerJoin("account as a", "a.id", "sub.account_id")
      .select(["sub.id", "sub.nonce", "sub.all_regions", "a.id as account_id", "a.email", "a.locale"])
      .select(
        sql<number[]>`coalesce((SELECT array_agg(r.region_id) FROM notification_subscription_region r WHERE r.subscription_id = sub.id), '{}')`.as("region_ids"),
      )
      .where("sub.phenomenon_id", "=", phenomenonId)
      .where("a.email", "is not", null)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb.selectFrom("notification_delivery as d").select("d.id").whereRef("d.account_id", "=", "a.id").where("d.snapshot_id", "=", snapshotId),
          ),
        ),
      )
      .orderBy("sub.id")
      .execute();
    return rows.map((row) => ({
      accountId: row.account_id,
      email: row.email as string,
      locale: row.locale,
      subscription: { id: row.id, nonce: row.nonce },
      regionIds: row.all_regions ? null : row.region_ids,
    }));
  }

  /**
   * Takes the account's row for the snapshot, with the regions its mail lists, if the day's
   * limit allows another mail. Its id; "taken" when another send has it; "over-limit".
   */
  private reserve(accountId: string, phenomenonId: number, snapshotId: number, computedAt: Date, listed: SnapshotAlert[]): Promise<number | "taken" | "over-limit"> {
    return this.transactions.run(async () => {
      await sql`SELECT pg_advisory_xact_lock(${mailLimitLockSpace})`.execute(this.db);
      const { rows } = await sql<{ today: string }>`
        SELECT count(*) AS today FROM notification_delivery
        WHERE reserved_at >= (date_trunc('day', now() AT TIME ZONE ${mailDayTimeZone}) AT TIME ZONE ${mailDayTimeZone})
      `.execute(this.db);
      if (Number(rows[0]?.today ?? 0) >= this.options.dailyMailLimit) {
        return "over-limit";
      }
      const row = await this.db
        .insertInto("notification_delivery")
        .values({ account_id: accountId, phenomenon_id: phenomenonId, snapshot_id: snapshotId, computed_at: computedAt })
        .onConflict((conflict) => conflict.columns(["account_id", "snapshot_id"]).doNothing())
        .returning("id")
        .executeTakeFirst();
      if (!row) {
        return "taken";
      }
      await this.db
        .insertInto("notification_delivery_region")
        .values(listed.map((alert, position) => ({ delivery_id: row.id, position, region_id: alert.regionId, previous_value: alert.previousValue, new_value: alert.newValue })))
        .execute();
      return row.id;
    });
  }
}
