import { Injectable } from "@nestjs/common";
import { sql } from "kysely";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";
import type { NewPhenomenon, NotificationSettings, Phenomenon } from "../domain/phenomenon.entity.js";
import { phenomenonFromRow } from "../phenomenon.mapper.js";
import type { PhenomenonRepositoryPort } from "./phenomenon.repository.port.js";

@Injectable()
export class PhenomenonRepository implements PhenomenonRepositoryPort {
  constructor(private readonly transactions: TransactionManager) {}

  private get db() {
    return this.transactions.connection;
  }

  async insert(phenomenon: NewPhenomenon): Promise<number> {
    const row = await this.db
      .insertInto("phenomenon")
      .values({
        name: phenomenon.name,
        description: phenomenon.description,
        characteristics: JSON.stringify(phenomenon.characteristics),
        weighting_function: JSON.stringify(phenomenon.weightingFunction),
        refresh_interval_minutes: phenomenon.refreshIntervalMinutes,
        category_id: phenomenon.categoryId,
        index_half_life_minutes: phenomenon.indexSmoothing?.halfLifeMinutes ?? null,
        index_rest_value: phenomenon.indexSmoothing?.restValue ?? null,
        index_color_stops: phenomenon.indexColorStops,
        ...notificationColumns(phenomenon.notifications),
        formal_complaint: JSON.stringify(phenomenon.formalComplaint),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  }

  async findForUpdate(id: number): Promise<Phenomenon | undefined> {
    const row = await this.db.selectFrom("phenomenon").selectAll().where("id", "=", id).forUpdate().executeTakeFirst();
    return row && phenomenonFromRow(row);
  }

  async save(phenomenon: Phenomenon): Promise<void> {
    const props = phenomenon.toProps();
    await this.db
      .updateTable("phenomenon")
      .set({
        name: props.name,
        description: props.description,
        status: props.status,
        characteristics: JSON.stringify(props.characteristics),
        weighting_function: JSON.stringify(props.weightingFunction),
        refresh_interval_minutes: props.refreshIntervalMinutes,
        category_id: props.categoryId,
        index_half_life_minutes: props.indexSmoothing?.halfLifeMinutes ?? null,
        index_rest_value: props.indexSmoothing?.restValue ?? null,
        index_color_stops: props.indexColorStops,
        ...notificationColumns(props.notifications),
        formal_complaint: JSON.stringify(props.formalComplaint),
        revision: props.revision,
        map_revision: props.mapRevision,
        updated_at: sql`now()`,
        ...(phenomenon.mapChanged && { map_changed_at: sql<Date>`now()` }),
      })
      .where("id", "=", props.id)
      .execute();
  }

  async delete(id: number): Promise<void> {
    await this.db.deleteFrom("phenomenon").where("id", "=", id).execute();
  }

  async findPublished(): Promise<{ id: number; refreshIntervalMinutes: number }[]> {
    const rows = await this.db
      .selectFrom("phenomenon")
      .select(["id", "refresh_interval_minutes"])
      .where("status", "=", "published")
      .orderBy("id")
      .execute();
    return rows.map((row) => ({ id: row.id, refreshIntervalMinutes: row.refresh_interval_minutes }));
  }

  transaction<T>(work: () => Promise<T>): Promise<T> {
    return this.transactions.run(work);
  }
}

/** Notification settings as their columns: all three null when there are none. */
function notificationColumns(notifications: NotificationSettings | null) {
  return {
    notification_threshold: notifications?.threshold ?? null,
    notification_window_minutes: notifications?.windowMinutes ?? null,
    notification_floor_stop: notifications?.floorStop ?? null,
  };
}
