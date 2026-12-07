// What other modules may use from the phenomenon module. Anything not exported here is internal.
export { PhenomenonIndexRebuildRequests } from "./database/phenomenon-index-rebuild.requests.js";
export { type PhenomenonSummary, PhenomenonReader } from "./database/phenomenon.reader.js";
export type { ChoiceOption, Characteristic, CharacteristicType } from "./domain/characteristic.js";
export type { PhenomenonStatus } from "./domain/phenomenon.entity.js";
export { PhenomenonNotFoundError } from "./domain/phenomenon.errors.js";
export { type IndexSnapshotSaved, indexSnapshotSavedEvent } from "./phenomenon.events.js";
export { PhenomenonModule } from "./phenomenon.module.js";
