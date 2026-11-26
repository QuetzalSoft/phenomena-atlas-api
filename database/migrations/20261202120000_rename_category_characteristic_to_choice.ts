import { type Kysely, sql } from "kysely";

// ADR 0019 in the system repository renames the characteristic type `category` to
// `choice`. Saved definitions are rewritten; nothing else about a characteristic changes.
// Incident reports are not touched: they store the key of the chosen option.
//
// The revision and updated_at stay as they are. The definition means the same thing, and
// a new revision would make every published phenomenon due for an index computation.

export async function up(db: Kysely<unknown>): Promise<void> {
  await retype(db, "category", "choice");
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await retype(db, "choice", "category");
}

async function retype(db: Kysely<unknown>, from: string, to: string): Promise<void> {
  await sql`
    UPDATE phenomenon
    SET characteristics = (
      SELECT jsonb_agg(
        CASE
          WHEN characteristic ->> 'type' = ${from}
            THEN jsonb_set(characteristic, '{type}', to_jsonb(${to}::text))
          ELSE characteristic
        END
        ORDER BY position
      )
      FROM jsonb_array_elements(characteristics) WITH ORDINALITY AS element(characteristic, position)
    )
    WHERE characteristics @> jsonb_build_array(jsonb_build_object('type', ${from}::text))
  `.execute(db);
}
