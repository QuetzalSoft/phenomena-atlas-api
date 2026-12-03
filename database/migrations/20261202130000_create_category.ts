import { type Kysely, sql } from "kysely";

// Categories group phenomena (ADR 0020 in the system repository). A phenomenon refers to its
// category by id; a draft may have none, which the API checks, so the column is nullable.

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("category")
    // An identity never hands out the same id twice, even after a delete.
    .addColumn("id", "integer", (column) => column.primaryKey().generatedAlwaysAsIdentity())
    .addColumn("name", "text", (column) => column.notNull())
    // The name as names are compared: lowercase, without accents, spaces collapsed. The API
    // computes it, because unaccent() is not immutable and cannot back a unique index.
    .addColumn("name_key", "text", (column) => column.notNull().unique())
    .addColumn("description", "text", (column) => column.notNull())
    .addColumn("created_at", "timestamptz", (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn("updated_at", "timestamptz", (column) => column.notNull().defaultTo(sql`now()`))
    .execute();

  // Categories are listed by name.
  await db.schema.createIndex("category_name_idx").on("category").expression(sql`lower(name), id`).execute();

  await db.schema
    .alterTable("phenomenon")
    // RESTRICT: a category in use cannot be deleted, whatever the phenomenon's status.
    .addColumn("category_id", "integer", (column) => column.references("category.id").onDelete("restrict"))
    .execute();

  // Finding whether a category is in use, and later the phenomena of one category.
  await db.schema.createIndex("phenomenon_category_idx").on("phenomenon").column("category_id").execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("phenomenon").dropColumn("category_id").execute();
  await db.schema.dropTable("category").execute();
}
