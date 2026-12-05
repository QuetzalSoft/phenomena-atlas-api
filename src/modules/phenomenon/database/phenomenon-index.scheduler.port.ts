/**
 * When a phenomenon's index is recomputed: on its schedule, once per refresh interval, and at
 * once after a change. Every call writes inside the open transaction, so it takes effect only
 * if the change that made it commits. See ADR 0018 in the system repository.
 */
export interface PhenomenonIndexSchedulerPort {
  /** Creates the phenomenon's schedule, or replaces it, starting one interval from now. */
  schedule(phenomenonId: number, refreshIntervalMinutes: number): Promise<void>;

  unschedule(phenomenonId: number): Promise<void>;

  /**
   * Queues a computation of the phenomenon. One already waiting for the same phenomenon
   * stands for both.
   */
  recomputeNow(phenomenonId: number): Promise<void>;

  /**
   * Queues the rebuild of the phenomenon's index history that was asked for (ADR 0032). One
   * already waiting for the same phenomenon stands for both.
   */
  rebuildHistoryNow(phenomenonId: number): Promise<void>;
}
