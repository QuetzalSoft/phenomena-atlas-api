/**
 * What a computation did: computed new values; only recorded the phenomenon's new revision,
 * because a smoothed index does not move on a change that does not affect it (ADR 0021); or
 * nothing, because the phenomenon is not published or there is no partition.
 */
export type IndexComputationOutcome = "computed" | "recorded" | "skipped";

export interface PhenomenonIndexCalculatorPort {
  /**
   * Replaces the phenomenon's index with a new computation, in the open transaction or in one
   * of its own, after any computation of the same phenomenon under way. A phenomenon that is
   * not published, or a database with no partition, is left alone.
   */
  recompute(phenomenonId: number): Promise<IndexComputationOutcome>;

  /**
   * The published phenomena whose index is missing or was computed from another revision or
   * partition version; none while there is no partition.
   */
  findOutdated(): Promise<number[]>;
}
