/** Where in the request body a definition breaks a rule, as a JSON Pointer, and the key involved if any. */
export interface DefinitionErrorDetails {
  path: string;
  key?: string;
}

/** A phenomenon definition the rules refuse. Every subclass has a stable code. */
export abstract class PhenomenonDefinitionError extends Error {
  abstract readonly code: string;

  constructor(
    message: string,
    readonly details: DefinitionErrorDetails,
  ) {
    super(message);
  }
}

export class DuplicateCharacteristicKeyError extends PhenomenonDefinitionError {
  readonly code = "duplicate_characteristic_key";

  constructor(path: string, key: string) {
    super(`Two characteristics have the key "${key}".`, { path, key });
  }
}

export class DuplicateChoiceOptionKeyError extends PhenomenonDefinitionError {
  readonly code = "duplicate_choice_option_key";

  constructor(path: string, key: string) {
    super(`Two options of the choice characteristic have the key "${key}".`, { path, key });
  }
}

export class ChoiceWithoutOptionsError extends PhenomenonDefinitionError {
  readonly code = "choice_without_options";

  constructor(path: string, key: string) {
    super(`Every option of the choice characteristic "${key}" is retired.`, { path, key });
  }
}

export class InvalidNumberRangeError extends PhenomenonDefinitionError {
  readonly code = "invalid_number_range";

  constructor(path: string, key: string) {
    super(`The minimum of "${key}" is greater than its maximum.`, { path, key });
  }
}

export class CharacteristicRemovedError extends PhenomenonDefinitionError {
  readonly code = "characteristic_removed";

  constructor(key: string) {
    super(`The saved characteristic "${key}" is missing. Retire it instead of removing it.`, {
      path: "/characteristics",
      key,
    });
  }
}

export class ChoiceOptionRemovedError extends PhenomenonDefinitionError {
  readonly code = "choice_option_removed";

  constructor(path: string, key: string) {
    super(`The saved option "${key}" is missing. Retire it instead of removing it.`, { path, key });
  }
}

export class CharacteristicTypeChangedError extends PhenomenonDefinitionError {
  readonly code = "characteristic_type_changed";

  constructor(path: string, key: string) {
    super(`The type of the saved characteristic "${key}" cannot change.`, { path, key });
  }
}

export class UnknownCharacteristicError extends PhenomenonDefinitionError {
  readonly code = "unknown_characteristic";

  constructor(path: string, key: string) {
    super(`No characteristic has the key "${key}".`, { path, key });
  }
}

export class CharacteristicRetiredError extends PhenomenonDefinitionError {
  readonly code = "characteristic_retired";

  constructor(path: string, key: string) {
    super(`The characteristic "${key}" is retired and cannot be used by the weighting function.`, { path, key });
  }
}

export class CharacteristicNotAggregableError extends PhenomenonDefinitionError {
  readonly code = "characteristic_not_aggregable";

  constructor(path: string, key: string) {
    super(`The characteristic "${key}" is text or a date, which the weighting function cannot use.`, { path, key });
  }
}

export class InvalidAggregateError extends PhenomenonDefinitionError {
  readonly code = "invalid_aggregate";

  constructor(path: string) {
    super("`count` takes no characteristic, and every other aggregate function needs one.", { path });
  }
}

export class WeightingFunctionTooLargeError extends PhenomenonDefinitionError {
  readonly code = "weighting_function_too_large";

  constructor() {
    super("The weighting function has more than 100 nodes or more than 20 levels.", { path: "/weightingFunction" });
  }
}

export class IncompleteWeightingFunctionError extends PhenomenonDefinitionError {
  readonly code = "incomplete_weighting_function";

  constructor(path: string) {
    super("The weighting function has a blank, which only a draft may have.", { path });
  }
}

export class UnknownCategoryError extends PhenomenonDefinitionError {
  readonly code = "unknown_category";

  constructor() {
    super("There is no category with that id.", { path: "/categoryId" });
  }
}

export class PhenomenonWithoutCategoryError extends PhenomenonDefinitionError {
  readonly code = "phenomenon_without_category";

  constructor() {
    super("A published or archived phenomenon needs a category. Only a draft may have none.", { path: "/categoryId" });
  }
}

export class InvalidIndexColorStopsError extends PhenomenonDefinitionError {
  readonly code = "invalid_index_color_stops";

  constructor() {
    super("The index color stops are neither strictly increasing nor strictly decreasing.", { path: "/indexColorStops" });
  }
}

export class PhenomenonWithoutIndexColorStopsError extends PhenomenonDefinitionError {
  readonly code = "phenomenon_without_index_color_stops";

  constructor() {
    super("A published or archived phenomenon needs index color stops. Only a draft may have none.", { path: "/indexColorStops" });
  }
}

/**
 * The notification window is shorter than the refresh interval, so there would be nothing to
 * compare with. Points at whichever of the two the change moved: the interval when it kept
 * the window, the window otherwise. ADR 0029.
 */
export class NotificationWindowTooShortError extends PhenomenonDefinitionError {
  readonly code = "notification_window_too_short";

  constructor(path: "/refreshIntervalMinutes" | "/notifications/windowMinutes") {
    super("The notification window is shorter than the refresh interval.", { path });
  }
}

/**
 * The notification floor is not the position of one of the color stops, or there are none.
 * Points at the stops when the change set new ones and kept the floor, at the floor otherwise.
 * ADR 0029.
 */
export class InvalidNotificationFloorError extends PhenomenonDefinitionError {
  readonly code = "invalid_notification_floor";

  constructor(path: "/indexColorStops" | "/notifications/floorStop") {
    super("The notification floor is not the position of one of the index color stops.", { path });
  }
}

export class ComplaintContactWithoutWayError extends PhenomenonDefinitionError {
  readonly code = "complaint_contact_without_way";

  constructor(contact: number) {
    super("A formal complaint contact needs at least one phone number or email address.", { path: `/formalComplaint/contacts/${contact}` });
  }
}

export class PhenomenonNotFoundError extends Error {
  readonly code = "phenomenon_not_found";

  constructor() {
    super("There is no phenomenon with that id.");
  }
}

export class IndexNotComputedError extends Error {
  readonly code = "index_not_computed";

  constructor() {
    super("The phenomenon's index has not been computed yet.");
  }
}

export class IndexSnapshotNotFoundError extends Error {
  readonly code = "index_snapshot_not_found";

  constructor() {
    super("The phenomenon's index history has no such snapshot.");
  }
}

export class PhenomenonRevisionConflictError extends Error {
  readonly code = "phenomenon_revision_conflict";

  constructor() {
    super("The phenomenon changed since the revision this change was made against. Reload it and try again.");
  }
}

export class InvalidStatusTransitionError extends Error {
  readonly code = "invalid_status_transition";

  constructor(from: string, to: string) {
    super(`A ${from} phenomenon cannot become ${to}.`);
  }
}

export class PhenomenonNotDraftError extends Error {
  readonly code = "phenomenon_not_draft";

  constructor() {
    super("Only a draft can be deleted. Archive a phenomenon that was published.");
  }
}
