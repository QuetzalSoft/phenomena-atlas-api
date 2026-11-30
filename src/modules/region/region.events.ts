/**
 * Published, through the job queue, in the transaction that saves a new partition version, so
 * its subscribers hear of every version that commits and of no other. It carries the version.
 */
export const partitionVersionSavedEvent = "partition-version-saved";

export interface PartitionVersionSaved {
  version: number;
}
