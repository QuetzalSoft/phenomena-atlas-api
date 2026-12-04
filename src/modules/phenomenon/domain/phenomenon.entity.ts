import { err, ok, type Result } from "neverthrow";
import { type Characteristic, checkCharacteristics } from "./characteristic.js";
import {
  IncompleteWeightingFunctionError,
  InvalidIndexColorStopsError,
  InvalidNotificationFloorError,
  InvalidStatusTransitionError,
  NotificationWindowTooShortError,
  type PhenomenonDefinitionError,
  PhenomenonNotDraftError,
  PhenomenonRevisionConflictError,
  PhenomenonWithoutCategoryError,
  PhenomenonWithoutIndexColorStopsError,
} from "./phenomenon.errors.js";
import { checkWeightingFunction, findBlank, type WeightingExpression } from "./weighting-expression.js";

export type PhenomenonStatus = "draft" | "published" | "archived";

/** What an admin defines about a phenomenon. */
export interface PhenomenonDefinition {
  name: string;
  description: string;
  characteristics: Characteristic[];
  weightingFunction: WeightingExpression;
}

/** The refresh interval a new phenomenon starts with, in minutes. ADR 0015. */
export const DEFAULT_REFRESH_INTERVAL_MINUTES = 60;

/** How a smoothed index forgets old reports. ADR 0024. */
export interface IndexSmoothing {
  /** In whole minutes: how long an old value takes to lose half its weight. */
  halfLifeMinutes: number;
  /** The value a region drifts towards while no report is filed in it. */
  restValue: number;
}

/** When the subscribers of a phenomenon are told that a region's index worsened. ADR 0029. */
export interface NotificationSettings {
  /** How much the index must worsen, in the units of the index. */
  threshold: number;
  /** In whole minutes: how far back the new index is compared. Never shorter than the refresh interval. */
  windowMinutes: number;
  /** The position of one of the color stops, from 0, a region must be at or beyond. Absent: any value. */
  floorStop?: number;
}

/**
 * How a phenomenon's index is recomputed and painted, and when its subscribers are told it
 * worsened. Not part of the definition an admin sends on creation, so a new phenomenon always
 * starts with the defaults. Their ranges and lengths are checked by the contract and the
 * database, not here; how they fit together is checked here.
 */
export interface IndexSettings {
  /** In whole minutes. ADR 0015. */
  refreshIntervalMinutes: number;
  /** Null when not smoothed. ADR 0021 and ADR 0024. */
  indexSmoothing: IndexSmoothing | null;
  /**
   * Where the map turns from green to red, strictly increasing or strictly decreasing; null
   * for none, which only a draft may have. ADR 0022.
   */
  indexColorStops: number[] | null;
  /** Null when nobody is told that a region worsened. ADR 0029. */
  notifications: NotificationSettings | null;
}

/**
 * Index settings sent with a new definition. An omitted one keeps its current value, so a
 * client that does not know about it cannot reset it.
 */
export type IndexSettingsChange = Partial<IndexSettings>;

/** A checked new phenomenon, ready to store. */
export interface NewPhenomenon extends PhenomenonDefinition, IndexSettings {
  /** The category's id, or null for none, which only a draft may have. ADR 0020 in the system repository. */
  categoryId: number | null;
}

export interface PhenomenonProps extends PhenomenonDefinition, IndexSettings {
  id: number;
  status: PhenomenonStatus;
  revision: number;
  /**
   * The category's id, or null for none. Only a draft may have none, but phenomena saved
   * before categories existed have none whatever their status, until an admin gives them one.
   * That the category exists is checked by the service and the database, not here.
   */
  categoryId: number | null;
}

/** The status changes allowed, by current status. Nothing goes back to draft. */
const transitions: Record<PhenomenonStatus, readonly PhenomenonStatus[]> = {
  draft: ["published"],
  published: ["archived"],
  archived: ["published"],
};

/**
 * Something the atlas maps. Its definition only grows, because the incident reports filed
 * under any earlier definition are immutable and must stay described by it. ADR 0012.
 */
export class Phenomenon {
  private constructor(private props: PhenomenonProps) {}

  /**
   * Checks a new phenomenon's definition. It starts as a draft, which may hold blanks and
   * have no category, with the default refresh interval, an index that is not smoothed, no
   * color stops and no notifications.
   */
  static checkNew(definition: PhenomenonDefinition, categoryId: number | null = null): Result<NewPhenomenon, PhenomenonDefinitionError> {
    return checkDefinition(definition, [], "draft").map(() => ({
      ...definition,
      refreshIntervalMinutes: DEFAULT_REFRESH_INTERVAL_MINUTES,
      indexSmoothing: null,
      indexColorStops: null,
      notifications: null,
      categoryId,
    }));
  }

  static restore(props: PhenomenonProps): Phenomenon {
    return new Phenomenon({ ...props });
  }

  get id(): number {
    return this.props.id;
  }

  get status(): PhenomenonStatus {
    return this.props.status;
  }

  get refreshIntervalMinutes(): number {
    return this.props.refreshIntervalMinutes;
  }

  toProps(): PhenomenonProps {
    return { ...this.props };
  }

  /**
   * Replaces the definition as a whole, if it was made against the latest revision. The index
   * settings and the category are the exceptions: when undefined, the current one is kept, so
   * a client that does not know about them cannot reset them. A null category or null color
   * stops leave the phenomenon without them, which only a draft may be. Null notifications turn
   * them off.
   */
  redefine(
    definition: PhenomenonDefinition,
    baseRevision: number,
    settings: IndexSettingsChange = {},
    categoryId?: number | null,
  ): Result<void, PhenomenonDefinitionError | PhenomenonRevisionConflictError> {
    if (baseRevision !== this.props.revision) {
      return err(new PhenomenonRevisionConflictError());
    }
    const checked = checkDefinition(definition, this.props.characteristics, this.props.status);
    if (checked.isErr()) {
      return err(checked.error);
    }
    const category = categoryId === undefined ? this.props.categoryId : categoryId;
    if (category === null && this.props.status !== "draft") {
      return err(new PhenomenonWithoutCategoryError());
    }
    const stops = settings.indexColorStops === undefined ? this.props.indexColorStops : settings.indexColorStops;
    if (stops !== null && !isStrictlyMonotonic(stops)) {
      return err(new InvalidIndexColorStopsError());
    }
    if (stops === null && this.props.status !== "draft") {
      return err(new PhenomenonWithoutIndexColorStopsError());
    }
    const interval = settings.refreshIntervalMinutes ?? this.props.refreshIntervalMinutes;
    const notifications = settings.notifications === undefined ? this.props.notifications : settings.notifications;
    const fits = checkNotifications(notifications, interval, stops, this.props);
    if (fits.isErr()) {
      return err(fits.error);
    }
    this.props = {
      ...this.props,
      ...definition,
      refreshIntervalMinutes: interval,
      // Null is a value here: it stops smoothing.
      indexSmoothing: settings.indexSmoothing === undefined ? this.props.indexSmoothing : settings.indexSmoothing && { ...settings.indexSmoothing },
      indexColorStops: stops === null ? null : [...stops],
      // Null is a value here too: it turns notifications off.
      notifications: notifications && { ...notifications },
      categoryId: category,
      revision: this.props.revision + 1,
    };
    return ok(undefined);
  }

  /**
   * Publishes, archives or republishes. Publishing needs a function with no blank, a category
   * and index color stops. Archiving does not, so that a phenomenon published before
   * categories or color stops existed can still be archived.
   */
  changeStatus(
    status: PhenomenonStatus,
    baseRevision: number,
  ): Result<
    void,
    | PhenomenonRevisionConflictError
    | InvalidStatusTransitionError
    | IncompleteWeightingFunctionError
    | PhenomenonWithoutCategoryError
    | PhenomenonWithoutIndexColorStopsError
  > {
    if (baseRevision !== this.props.revision) {
      return err(new PhenomenonRevisionConflictError());
    }
    if (!transitions[this.props.status].includes(status)) {
      return err(new InvalidStatusTransitionError(this.props.status, status));
    }
    const blank = status === "published" ? findBlank(this.props.weightingFunction) : undefined;
    if (blank !== undefined) {
      return err(new IncompleteWeightingFunctionError(blank));
    }
    if (status === "published" && this.props.categoryId === null) {
      return err(new PhenomenonWithoutCategoryError());
    }
    if (status === "published" && this.props.indexColorStops === null) {
      return err(new PhenomenonWithoutIndexColorStopsError());
    }
    this.props = { ...this.props, status, revision: this.props.revision + 1 };
    return ok(undefined);
  }

  /** Only a draft can be deleted: one ever published may have reports. */
  checkDeletable(): Result<void, PhenomenonNotDraftError> {
    return this.props.status === "draft" ? ok(undefined) : err(new PhenomenonNotDraftError());
  }
}

/** Whether each stop is greater than the one before, or each is smaller. */
function isStrictlyMonotonic(stops: readonly number[]): boolean {
  const steps = stops.slice(1).map((stop, i) => stop - (stops[i] as number));
  return steps.every((step) => step > 0) || steps.every((step) => step < 0);
}

/**
 * Whether notification settings fit the refresh interval and the color stops they will be saved
 * with (ADR 0029). Either side may be what the change moved, so each error points at the side
 * that moved while the other was kept, and at the notifications otherwise.
 */
function checkNotifications(
  notifications: NotificationSettings | null,
  interval: number,
  stops: readonly number[] | null,
  current: IndexSettings,
): Result<void, NotificationWindowTooShortError | InvalidNotificationFloorError> {
  if (notifications === null) {
    return ok(undefined);
  }
  if (notifications.windowMinutes < interval) {
    const onlyIntervalMoved = interval !== current.refreshIntervalMinutes && notifications.windowMinutes === current.notifications?.windowMinutes;
    return err(new NotificationWindowTooShortError(onlyIntervalMoved ? "/refreshIntervalMinutes" : "/notifications/windowMinutes"));
  }
  const floor = notifications.floorStop;
  if (floor !== undefined && (stops === null || floor >= stops.length)) {
    const onlyStopsMoved = !sameStops(stops, current.indexColorStops) && floor === current.notifications?.floorStop;
    return err(new InvalidNotificationFloorError(onlyStopsMoved ? "/indexColorStops" : "/notifications/floorStop"));
  }
  return ok(undefined);
}

function sameStops(a: readonly number[] | null, b: readonly number[] | null): boolean {
  return a === null || b === null ? a === b : a.length === b.length && a.every((stop, i) => stop === b[i]);
}

function checkDefinition(
  definition: PhenomenonDefinition,
  saved: readonly Characteristic[],
  status: PhenomenonStatus,
): Result<void, PhenomenonDefinitionError> {
  return checkCharacteristics(definition.characteristics, saved).andThen(() =>
    checkWeightingFunction(definition.weightingFunction, definition.characteristics, { complete: status !== "draft" }),
  );
}
