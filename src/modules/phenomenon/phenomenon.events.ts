/**
 * Published by a live computation of a phenomenon's index, in the transaction that saves its
 * snapshot, so that whoever subscribes acts on it only if it commits. A history rebuild never
 * publishes it (ADR 0029, ADR 0032).
 */
export const indexSnapshotSavedEvent = "phenomenon-index-snapshot-saved";

/** The data of `indexSnapshotSavedEvent`. */
export interface IndexSnapshotSaved {
  phenomenonId: number;
  snapshotId: number;
}
