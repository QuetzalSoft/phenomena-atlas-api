// What other modules may use from the region module. Anything not exported here is internal.
export { RegionReader, type RegionSummary } from "./database/region.reader.js";
export { type PartitionVersionSaved, partitionVersionSavedEvent } from "./region.events.js";
export { RegionModule } from "./region.module.js";
