import { Injectable } from "@nestjs/common";
import { sql } from "kysely";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";
import type { SubscriptionRegions } from "../domain/subscription.js";
import type { SignedSubscription } from "../domain/unsubscribe-token.js";
import type { SubscriptionRepositoryPort } from "./subscription.repository.port.js";

@Injectable()
export class SubscriptionRepository implements SubscriptionRepositoryPort {
  constructor(private readonly transactions: TransactionManager) {}

  private get db() {
    return this.transactions.connection;
  }

  async put({ accountId, phenomenonId, regions, nonce }: { accountId: string; phenomenonId: number; regions: SubscriptionRegions; nonce: string }): Promise<void> {
    // One statement for both, so two first requests racing each other end with one subscription.
    // The nonce is left out of the update, so replacing keeps it.
    const { id } = await this.db
      .insertInto("notification_subscription")
      .values({ account_id: accountId, phenomenon_id: phenomenonId, all_regions: regions === "all", nonce })
      .onConflict((conflict) =>
        conflict.columns(["account_id", "phenomenon_id"]).doUpdateSet((eb) => ({ all_regions: eb.ref("excluded.all_regions"), updated_at: sql`now()` })),
      )
      .returning("id")
      .executeTakeFirstOrThrow();
    await this.db.deleteFrom("notification_subscription_region").where("subscription_id", "=", id).execute();
    if (regions !== "all") {
      await this.db
        .insertInto("notification_subscription_region")
        .values(regions.map((regionId) => ({ subscription_id: id, region_id: regionId })))
        .execute();
    }
  }

  async deleteMine(accountId: string, phenomenonId: number): Promise<boolean> {
    const result = await this.db
      .deleteFrom("notification_subscription")
      .where("account_id", "=", accountId)
      .where("phenomenon_id", "=", phenomenonId)
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  findSigned(id: number): Promise<SignedSubscription | undefined> {
    return this.db.selectFrom("notification_subscription").select(["id", "nonce"]).where("id", "=", id).executeTakeFirst();
  }

  async deleteSigned({ id, nonce }: SignedSubscription): Promise<boolean> {
    const result = await this.db.deleteFrom("notification_subscription").where("id", "=", id).where("nonce", "=", nonce).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  transaction<T>(work: () => Promise<T>): Promise<T> {
    return this.transactions.run(work);
  }
}
