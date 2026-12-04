import { type Kysely, sql } from "kysely";

// An account following a phenomenon, in all its regions or in some. See
// docs/adr/0029-index-worsening-notifications.md in the system repository.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("notification_subscription")
    // An identity never hands out the same id twice, so a deleted subscription's link can never
    // point at a later one.
    .addColumn("id", "integer", (column) => column.primaryKey().generatedAlwaysAsIdentity())
    // Deleting an account deletes its subscriptions.
    .addColumn("account_id", "uuid", (column) => column.notNull().references("account.id").onDelete("cascade"))
    // Only a published phenomenon can be followed, and only a draft can be deleted, so this
    // never cascades in practice; it keeps a subscription from ever blocking a deletion.
    .addColumn("phenomenon_id", "integer", (column) => column.notNull().references("phenomenon.id").onDelete("cascade"))
    // True: every region, including those a later partition version adds. False: the regions
    // in notification_subscription_region.
    .addColumn("all_regions", "boolean", (column) => column.notNull())
    // Random, made with the subscription and kept when its regions change. Its unsubscribe
    // token signs it with the id, so deleting the subscription makes the token useless.
    .addColumn("nonce", "text", (column) => column.notNull().check(sql`char_length(nonce) >= 32`))
    .addColumn("created_at", "timestamptz", (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn("updated_at", "timestamptz", (column) => column.notNull().defaultTo(sql`now()`))
    // At most one per account and phenomenon; it also serves the account's own lookups.
    .addUniqueConstraint("notification_subscription_account_phenomenon_key", ["account_id", "phenomenon_id"])
    .execute();
  // Who follows a phenomenon, read after each of its computations.
  await db.schema.createIndex("notification_subscription_phenomenon_idx").on("notification_subscription").column("phenomenon_id").execute();

  await db.schema
    .createTable("notification_subscription_region")
    .addColumn("subscription_id", "integer", (column) => column.notNull().references("notification_subscription.id").onDelete("cascade"))
    // Region ids are never reused, so a region a later version retires stays here and produces nothing.
    .addColumn("region_id", "integer", (column) => column.notNull().references("region.id"))
    // A region listed twice counts once.
    .addPrimaryKeyConstraint("notification_subscription_region_pkey", ["subscription_id", "region_id"])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("notification_subscription_region").execute();
  await db.schema.dropTable("notification_subscription").execute();
}
