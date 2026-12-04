import { sql, type Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable("account")
    // The language the account's owner prefers, for the interface and for the mail the API
    // sends (ADR 0025). Existing accounts start in Spanish, the product's default.
    .addColumn("locale", "text", (column) =>
      column.notNull().defaultTo("es").check(sql`locale IN ('es', 'en')`),
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("account").dropColumn("locale").execute();
}
