import { Injectable } from "@nestjs/common";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";

/** Reads categories for other modules, inside their transaction when one is open. */
@Injectable()
export class CategoryReader {
  constructor(private readonly transactions: TransactionManager) {}

  /**
   * Whether a category with that id exists. Inside a transaction it cannot be deleted until
   * the transaction ends, so a phenomenon can be saved in it without racing a delete.
   */
  async existsShared(id: number): Promise<boolean> {
    const row = await this.transactions.connection
      .selectFrom("category")
      .select("id")
      .where("id", "=", id)
      .forKeyShare()
      .executeTakeFirst();
    return row !== undefined;
  }
}
