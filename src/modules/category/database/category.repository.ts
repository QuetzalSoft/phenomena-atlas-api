import { Injectable } from "@nestjs/common";
import { sql } from "kysely";
import { err, ok, type Result } from "neverthrow";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";
import { type CategoryDefinition, categoryNameKey } from "../domain/category.js";
import { CategoryInUseError, CategoryNameTakenError, CategoryNotFoundError } from "../domain/category.errors.js";
import type { CategoryRepositoryPort } from "./category.repository.port.js";

// PostgreSQL's SQLSTATE codes for the constraints the table relies on.
const uniqueViolation = "23505";
// ON DELETE RESTRICT answers restrict_violation; NO ACTION would answer foreign_key_violation.
const referenceViolations = new Set(["23001", "23503"]);

@Injectable()
export class CategoryRepository implements CategoryRepositoryPort {
  constructor(private readonly transactions: TransactionManager) {}

  private get db() {
    return this.transactions.connection;
  }

  async insert(definition: CategoryDefinition): Promise<Result<number, CategoryNameTakenError>> {
    const nameKey = categoryNameKey(definition.name);
    // ON CONFLICT rather than a check first: two admins creating the same name at once both
    // get an answer, and neither gets an error from the unique constraint.
    const row = await this.db
      .insertInto("category")
      .values({ name: definition.name, name_key: nameKey, description: definition.description })
      .onConflict((conflict) => conflict.column("name_key").doNothing())
      .returning("id")
      .executeTakeFirst();
    if (row) {
      return ok(row.id);
    }
    return err(new CategoryNameTakenError(await this.idWithNameKey(nameKey)));
  }

  async update(id: number, definition: CategoryDefinition): Promise<Result<void, CategoryNotFoundError | CategoryNameTakenError>> {
    const nameKey = categoryNameKey(definition.name);
    try {
      const updated = await this.db
        .updateTable("category")
        .set({ name: definition.name, name_key: nameKey, description: definition.description, updated_at: sql`now()` })
        .where("id", "=", id)
        .executeTakeFirst();
      return updated.numUpdatedRows === 0n ? err(new CategoryNotFoundError()) : ok(undefined);
    } catch (error) {
      if (sqlState(error) === uniqueViolation) {
        return err(new CategoryNameTakenError(await this.idWithNameKey(nameKey)));
      }
      throw error;
    }
  }

  async delete(id: number): Promise<Result<void, CategoryNotFoundError | CategoryInUseError>> {
    try {
      const deleted = await this.db.deleteFrom("category").where("id", "=", id).executeTakeFirst();
      return deleted.numDeletedRows === 0n ? err(new CategoryNotFoundError()) : ok(undefined);
    } catch (error) {
      // The foreign key from phenomenon is ON DELETE RESTRICT, so the database is what keeps a
      // category in use from going away, even under a concurrent assignment.
      if (referenceViolations.has(sqlState(error) ?? "")) {
        return err(new CategoryInUseError());
      }
      throw error;
    }
  }

  private async idWithNameKey(nameKey: string): Promise<number> {
    const row = await this.db.selectFrom("category").select("id").where("name_key", "=", nameKey).executeTakeFirstOrThrow();
    return row.id;
  }
}

function sqlState(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}
