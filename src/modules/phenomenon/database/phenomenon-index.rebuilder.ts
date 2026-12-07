import { Inject, Injectable, Logger } from "@nestjs/common";
import { type RawBuilder, sql } from "kysely";
import { TransactionManager } from "../../../libs/db/transaction-manager.js";
import type { Characteristic } from "../domain/characteristic.js";
import type { WeightingExpression } from "../domain/weighting-expression.js";
import { PHENOMENON_INDEX_SCHEDULER } from "../phenomenon.di-tokens.js";
import { phenomenonIndexLockSpace } from "./phenomenon-index.calculator.js";
import { indexHistoryTimeZone, indexHistoryWholeDays } from "./phenomenon-index-history.js";
import { blendValues, keptShare, planRebuildSteps, startOfDay } from "./phenomenon-index-rebuild.steps.js";
import type { PhenomenonIndexSchedulerPort } from "./phenomenon-index.scheduler.port.js";
import { valuesSql } from "./phenomenon-index.values.sql.js";
import { reportEffectiveAt } from "./report-effective-at.sql.js";
import { weightingKey, weightingSql } from "./weighting-expression.sql.js";

/**
 * What a rebuild did: rebuilt the history, or found nothing to do (no request, or the
 * phenomenon cannot be computed), or found the definition changed under it and left the request
 * for the next job.
 */
export type IndexRebuildOutcome = "rebuilt" | "requeued" | "nothing";

/** What a rebuild reads of the phenomenon, fixed when it starts and checked again when it ends. */
interface Definition {
  revision: number;
  partitionVersion: number;
  key: string;
  characteristics: Characteristic[];
  weighting: WeightingExpression;
  smoothing: { halfLifeMinutes: number; restValue: number } | undefined;
  refreshIntervalMinutes: number;
}

interface Basis extends Definition {
  /** The first day to rebuild, `YYYY-MM-DD` in the metropolitan area. */
  fromDate: string;
  /** When the work started, by the database's clock. Nothing counts that happened after it, until the swap. */
  startedAt: Date;
  /** The greatest report id at that moment; NULL when there were no reports. */
  lastReportId: number | null;
  /**
   * The snapshot a smoothed replay goes on from: the last one before `fromDate`, when it was
   * made under the current revision, partition version and weighting key. Without it, the
   * replay starts from nothing.
   */
  base: Step | undefined;
}

/** The index after a step: its instant, and the value of each region. */
interface Step {
  instant: Date;
  regionIds: number[];
  values: (number | null)[];
}

interface Snapshot {
  computedAt: Date;
  regionIds: number[];
  values: (number | null)[];
}

interface Replay {
  snapshots: Snapshot[];
  /** The index after the last step, or the base when there was no step; none when there was neither. */
  last: Step | undefined;
}

/** Rows a statement inserts at once, so that its parameters stay far from the driver's limit. */
const insertChunk = 500;

/**
 * Rebuilds the history of a phenomenon's index after a bulk load of reports from the past, by
 * replaying it from the request's day to now over the current definition and partition. See
 * ADR 0032 in the system repository.
 *
 * The lock of the index is held only twice, briefly: to fix the reports and the instant the
 * replay goes up to, and to swap the rebuilt history in. Between them live computations go on,
 * and the swap replaces what they wrote.
 */
@Injectable()
export class PhenomenonIndexRebuilder {
  private readonly logger = new Logger("IndexRebuild");

  constructor(
    private readonly transactions: TransactionManager,
    @Inject(PHENOMENON_INDEX_SCHEDULER) private readonly scheduler: PhenomenonIndexSchedulerPort,
  ) {}

  private get db() {
    return this.transactions.connection;
  }

  async rebuild(phenomenonId: number): Promise<IndexRebuildOutcome> {
    const basis = await this.begin(phenomenonId);
    if (basis === undefined) {
      return "nothing";
    }
    const replay = await this.replay(phenomenonId, basis);
    const outcome = await this.swap(phenomenonId, basis, replay);
    this.logger.log(`Index history of phenomenon ${phenomenonId} from ${basis.fromDate}: ${outcome}.`);
    return outcome;
  }

  /** Marks the request as running and fixes what the replay goes up to. */
  private begin(phenomenonId: number): Promise<Basis | undefined> {
    return this.transactions.run(async () => {
      await this.lock(phenomenonId);
      const { rows } = await sql<{ from_date: string }>`
        SELECT from_date::text AS from_date FROM phenomenon_index_rebuild_request WHERE phenomenon_id = ${phenomenonId}
      `.execute(this.db);
      const request = rows[0];
      if (request === undefined) {
        return undefined;
      }
      const definition = await this.readDefinition(phenomenonId);
      const computation = await this.db
        .selectFrom("phenomenon_index_computation")
        .select("phenomenon_id")
        .where("phenomenon_id", "=", phenomenonId)
        .executeTakeFirst();
      // Not published, no partition, or never computed: the next computation counts every report
      // anyway, so there is no history to rebuild.
      if (definition === undefined || computation === undefined) {
        await this.deleteRequest(phenomenonId);
        return undefined;
      }
      const startedAt = await this.clock();
      const lastReportId = await this.lastReportId(phenomenonId);
      const base = definition.smoothing ? await this.readBase(phenomenonId, definition, request.from_date) : undefined;
      await sql`UPDATE phenomenon_index_rebuild_request SET started_at = ${startedAt} WHERE phenomenon_id = ${phenomenonId}`.execute(this.db);
      return { ...definition, fromDate: request.from_date, startedAt, lastReportId, base };
    });
  }

  /** Computes every step in memory, without the lock. Reports only ever get added, so the ones read stay the same. */
  private async replay(phenomenonId: number, basis: Basis): Promise<Replay> {
    const steps = planRebuildSteps({
      fromDate: basis.fromDate,
      now: basis.startedAt,
      refreshIntervalMinutes: basis.refreshIntervalMinutes,
      timeZone: indexHistoryTimeZone,
      wholeDays: indexHistoryWholeDays,
    });
    const snapshots: Snapshot[] = [];
    // A smoothed index goes on from the step before it; its first step, from the base or from nothing.
    let last: Replay["last"] = basis.base;
    for (const instant of steps) {
      const computed = await this.valuesOf(phenomenonId, basis, this.readUpTo(basis.lastReportId, instant, basis.smoothing ? last?.instant : undefined));
      const values =
        basis.smoothing && last
          ? blendValues(
              valuesIn(last, computed.regionIds),
              computed.values,
              keptShare(instant.getTime() - last.instant.getTime(), basis.smoothing.halfLifeMinutes),
              basis.smoothing.restValue,
            )
          : computed.values;
      snapshots.push({ computedAt: instant, regionIds: computed.regionIds, values });
      last = { instant, regionIds: computed.regionIds, values };
    }
    return { snapshots, last };
  }

  /**
   * One more step to now over the reports filed since, then replaces the history from the
   * request's day, the current index and the computation record. Does nothing but ask again when
   * the definition or the partition changed meanwhile: the replay is of another map.
   */
  private swap(phenomenonId: number, basis: Basis, replay: Replay): Promise<IndexRebuildOutcome> {
    return this.transactions.run(async () => {
      await this.lock(phenomenonId);
      const definition = await this.readDefinition(phenomenonId);
      if (definition === undefined) {
        await this.deleteRequest(phenomenonId);
        return "nothing";
      }
      if (definition.revision !== basis.revision || definition.partitionVersion !== basis.partitionVersion || definition.key !== basis.key) {
        await this.requeue(phenomenonId);
        return "requeued";
      }

      const now = await this.clock();
      const lastReportId = await this.lastReportId(phenomenonId);
      const computed = await this.valuesOf(phenomenonId, basis, this.readSince(basis, replay, lastReportId));
      const values =
        basis.smoothing && replay.last
          ? blendValues(
              valuesIn(replay.last, computed.regionIds),
              computed.values,
              keptShare(now.getTime() - replay.last.instant.getTime(), basis.smoothing.halfLifeMinutes),
              basis.smoothing.restValue,
            )
          : computed.values;
      const snapshots = [...replay.snapshots, { computedAt: now, regionIds: computed.regionIds, values }];

      // From the first step on: the snapshot that closes the day before still holds, since no
      // report of the load counts before the end of its first day.
      await this.db
        .deleteFrom("phenomenon_index_snapshot")
        .where("phenomenon_id", "=", phenomenonId)
        .where("computed_at", ">=", (snapshots[0] as Snapshot).computedAt)
        .execute();
      for (let start = 0; start < snapshots.length; start += insertChunk) {
        await this.db
          .insertInto("phenomenon_index_snapshot")
          .values(
            snapshots.slice(start, start + insertChunk).map((snapshot) => ({
              phenomenon_id: phenomenonId,
              computed_at: snapshot.computedAt,
              phenomenon_revision: basis.revision,
              partition_version: basis.partitionVersion,
              region_ids: snapshot.regionIds,
              index_values: snapshot.values,
              rebuilt: true,
              weighting_key: basis.key,
            })),
          )
          .execute();
      }

      await this.db.deleteFrom("phenomenon_index").where("phenomenon_id", "=", phenomenonId).execute();
      for (let start = 0; start < computed.regionIds.length; start += insertChunk) {
        await this.db
          .insertInto("phenomenon_index")
          .values(computed.regionIds.slice(start, start + insertChunk).map((regionId, offset) => ({ phenomenon_id: phenomenonId, region_id: regionId, value: values[start + offset] ?? null })))
          .execute();
      }
      const computation = {
        computed_at: now,
        phenomenon_revision: basis.revision,
        partition_version: basis.partitionVersion,
        last_report_id: lastReportId,
        weighting_key: basis.key,
      };
      await this.db
        .insertInto("phenomenon_index_computation")
        .values({ phenomenon_id: phenomenonId, ...computation })
        .onConflict((conflict) => conflict.column("phenomenon_id").doUpdateSet(computation))
        .execute();

      // A load that asked again while this ran leaves its request, which runs next.
      const { rows } = await sql`
        DELETE FROM phenomenon_index_rebuild_request
        WHERE phenomenon_id = ${phenomenonId} AND requested_at <= ${basis.startedAt}
        RETURNING phenomenon_id
      `.execute(this.db);
      if (rows.length === 0) {
        await this.requeue(phenomenonId);
      }
      return "rebuilt";
    });
  }

  /** Leaves the request waiting and queues another job for it. */
  private async requeue(phenomenonId: number): Promise<void> {
    await sql`UPDATE phenomenon_index_rebuild_request SET started_at = NULL WHERE phenomenon_id = ${phenomenonId}`.execute(this.db);
    await this.scheduler.rebuildHistoryNow(phenomenonId);
  }

  private async deleteRequest(phenomenonId: number): Promise<void> {
    await this.db.deleteFrom("phenomenon_index_rebuild_request").where("phenomenon_id", "=", phenomenonId).execute();
  }

  /** The same exclusive lock a live computation takes, which a report being filed takes in shared mode. */
  private async lock(phenomenonId: number): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(${phenomenonIndexLockSpace}::integer, ${phenomenonId}::integer)`.execute(this.db);
  }

  /** The database's clock now, unlike now(), which is when the transaction started. */
  private async clock(): Promise<Date> {
    const { rows } = await sql<{ instant: Date }>`SELECT clock_timestamp() AS instant`.execute(this.db);
    return (rows[0] as { instant: Date }).instant;
  }

  private async lastReportId(phenomenonId: number): Promise<number | null> {
    const { lastReportId } = await this.db
      .selectFrom("incident_report")
      .select((eb) => eb.fn.max("id").as("lastReportId"))
      .where("phenomenon_id", "=", phenomenonId)
      .executeTakeFirstOrThrow();
    return lastReportId;
  }

  /**
   * The last snapshot before `fromDate` starts, when it was made under `definition`: none of the
   * reports loaded since counts before the end of `fromDate`, so it still holds. None when
   * `fromDate` is the limit one year back, since reports older than that may have been loaded,
   * which count in the first step and which the snapshot never counted.
   */
  private async readBase(phenomenonId: number, definition: Definition, fromDate: string): Promise<Step | undefined> {
    const { rows } = await sql<{ computed_at: Date; phenomenon_revision: number; partition_version: number; weighting_key: string | null; region_ids: number[]; index_values: (number | null)[] }>`
      SELECT computed_at, phenomenon_revision, partition_version, weighting_key, region_ids, index_values
      FROM phenomenon_index_snapshot
      WHERE phenomenon_id = ${phenomenonId}
        AND computed_at <= ${startOfDay(fromDate, indexHistoryTimeZone).toISOString()}::timestamptz
        AND ${fromDate}::date > ((now() AT TIME ZONE ${indexHistoryTimeZone})::date - interval '1 year')::date
      ORDER BY computed_at DESC
      LIMIT 1
    `.execute(this.db);
    const snapshot = rows[0];
    if (
      snapshot === undefined ||
      snapshot.phenomenon_revision !== definition.revision ||
      snapshot.partition_version !== definition.partitionVersion ||
      snapshot.weighting_key !== definition.key
    ) {
      return undefined;
    }
    return { instant: snapshot.computed_at, regionIds: snapshot.region_ids, values: snapshot.index_values };
  }

  /** The published phenomenon's definition and the current partition version; undefined when either is missing. */
  private async readDefinition(phenomenonId: number): Promise<Definition | undefined> {
    const phenomenon = await this.db
      .selectFrom("phenomenon")
      // The map revision: a change to the formal complaint alone does not change the map (ADR 0030).
      .select(["status", "map_revision as revision", "characteristics", "weighting_function", "index_half_life_minutes", "index_rest_value", "refresh_interval_minutes"])
      .where("id", "=", phenomenonId)
      .executeTakeFirst();
    const { version } = await this.db
      .selectFrom("partition_version")
      .select((eb) => eb.fn.max("number").as("version"))
      .executeTakeFirstOrThrow();
    if (phenomenon?.status !== "published" || version === null) {
      return undefined;
    }
    // Only ever written from a checked domain definition.
    const weighting = phenomenon.weighting_function as WeightingExpression;
    const characteristics = phenomenon.characteristics as Characteristic[];
    return {
      revision: phenomenon.revision,
      partitionVersion: version,
      key: weightingKey(weighting, characteristics),
      characteristics,
      weighting,
      smoothing:
        phenomenon.index_half_life_minutes === null || phenomenon.index_rest_value === null
          ? undefined
          : { halfLifeMinutes: phenomenon.index_half_life_minutes, restValue: phenomenon.index_rest_value },
      refreshIntervalMinutes: phenomenon.refresh_interval_minutes,
    };
  }

  /**
   * The reports a step counts: those filed up to the id that was fixed, that count at or before
   * the step, and for a smoothed index only those that count after the step before it.
   */
  private readUpTo(lastReportId: number | null, instant: Date, after: Date | undefined): RawBuilder<boolean> {
    if (lastReportId === null) {
      return sql<boolean>`false`;
    }
    return sql<boolean>`
      incident_report.id <= ${lastReportId}
      AND ${reportEffectiveAt} <= ${instant.toISOString()}::timestamptz
      ${after === undefined ? sql`` : sql`AND ${reportEffectiveAt} > ${after.toISOString()}::timestamptz`}
    `;
  }

  /**
   * The reports the last step counts: every one for an index that is not smoothed or has no
   * step before it. For a smoothed one, those that count after the last step, and those filed
   * since the rebuild started, whenever they count: they were not there to be counted before.
   */
  private readSince(basis: Basis, replay: Replay, lastReportId: number | null): RawBuilder<boolean> {
    if (lastReportId === null) {
      return sql<boolean>`false`;
    }
    if (!basis.smoothing || !replay.last) {
      return sql<boolean>`incident_report.id <= ${lastReportId}`;
    }
    return sql<boolean>`
      incident_report.id <= ${lastReportId}
      AND (${reportEffectiveAt} > ${replay.last.instant.toISOString()}::timestamptz OR incident_report.id > ${basis.lastReportId ?? 0})
    `;
  }

  /** The weighting function's value for every region of the current partition, over the reports that `read` selects. */
  private async valuesOf(
    phenomenonId: number,
    definition: Definition,
    read: RawBuilder<boolean>,
  ): Promise<{ regionIds: number[]; values: (number | null)[] }> {
    const value = weightingSql(definition.weighting, definition.characteristics, { report: "report", regionState: "current_region" });
    const { rows } = await sql<{ region_id: number; value: number | null }>`
      SELECT computed.region_id, computed.value::double precision AS value
      FROM (${valuesSql(phenomenonId, value, read)}) AS computed
      ORDER BY computed.region_id
    `.execute(this.db);
    return { regionIds: rows.map((row) => row.region_id), values: rows.map((row) => row.value) };
  }
}

/** The values of `step` in the order of `regionIds`; a region it has no value for has none. */
function valuesIn(step: Step, regionIds: readonly number[]): (number | null)[] {
  if (step.regionIds.length === regionIds.length && step.regionIds.every((id, index) => id === regionIds[index])) {
    return step.values;
  }
  const byRegion = new Map(step.regionIds.map((id, index) => [id, step.values[index] ?? null]));
  return regionIds.map((id) => byRegion.get(id) ?? null);
}
