export interface PhenomenonIndexCalculatorPort {
  /**
   * Replaces the phenomenon's index with a new computation, in the open transaction or in one
   * of its own, after any computation of the same phenomenon under way. A phenomenon that is
   * not published, or a database with no partition, is left alone. Resolves to whether it
   * computed.
   */
  recompute(phenomenonId: number): Promise<"computed" | "skipped">;

  /**
   * The published phenomena whose index is missing or was computed from another revision or
   * partition version; none while there is no partition.
   */
  findOutdated(): Promise<number[]>;
}
