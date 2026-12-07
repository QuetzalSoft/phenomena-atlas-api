import { type Kysely, sql } from "kysely";
import type { Schemas } from "../../../libs/api/contract.js";
import type { Database } from "../../../libs/db/database.js";

export interface SubscriptionFilters {
  accountId: string;
  phenomenonId?: number;
  /** Admins see drafts and archived phenomena; anyone else sees only the subscriptions to published ones. */
  includeUnpublished: boolean;
}

/** An account's subscriptions as the contract returns them, by phenomenon name. */
export async function readSubscriptions(db: Kysely<Database>, { accountId, phenomenonId, includeUnpublished }: SubscriptionFilters): Promise<Schemas["Subscription"][]> {
  let query = db
    .selectFrom("notification_subscription as s")
    .innerJoin("phenomenon as p", "p.id", "s.phenomenon_id")
    .select([
      "s.phenomenon_id",
      "p.name as phenomenon_name",
      "s.all_regions",
      "s.created_at",
      "s.updated_at",
      sql<number[]>`coalesce((
        SELECT array_agg(r.region_id ORDER BY r.region_id) FROM notification_subscription_region r WHERE r.subscription_id = s.id
      ), '{}')`.as("region_ids"),
    ])
    .where("s.account_id", "=", accountId)
    // As phenomena are listed.
    .orderBy(sql`lower(p.name)`)
    .orderBy("p.id");
  if (phenomenonId !== undefined) {
    query = query.where("s.phenomenon_id", "=", phenomenonId);
  }
  if (!includeUnpublished) {
    query = query.where("p.status", "=", "published");
  }
  const rows = await query.execute();
  return rows.map((row) => ({
    phenomenonId: row.phenomenon_id,
    phenomenonName: row.phenomenon_name,
    regions: row.all_regions ? "all" : row.region_ids,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }));
}
