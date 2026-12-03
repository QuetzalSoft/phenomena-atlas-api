import { err, ok, type Result } from "neverthrow";
import { type Characteristic, checkCharacteristics } from "./characteristic.js";
import {
  IncompleteWeightingFunctionError,
  IndexLevelsMismatchError,
  WhatsappNumberWithoutCountryCodeError,
  InvalidIndexColorStopsError,
  InvalidStatusTransitionError,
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

/** Someone to call or write to on WhatsApp. ADR 0026. */
export interface LevelContact {
  label: string;
  channel: "phone" | "whatsapp";
  /** Digits, spaces and an optional leading +. A WhatsApp number starts with +. */
  number: string;
}

/** What a region at one color stop is told. ADR 0026. */
export interface IndexLevel {
  name: string;
  /** Plain text. May be empty. */
  recommendation: string;
  contacts: LevelContact[];
}

/**
 * How a phenomenon's index is recomputed and painted. Not part of the definition an admin
 * sends on creation, so a new phenomenon always starts with the defaults. Their ranges and
 * lengths are checked by the contract and the database, not here.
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
  /** One per color stop, in the same order; null for none. ADR 0026. */
  indexLevels: IndexLevel[] | null;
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
   * have no category, with the default refresh interval and an index that is not smoothed.
   */
  static checkNew(definition: PhenomenonDefinition, categoryId: number | null = null): Result<NewPhenomenon, PhenomenonDefinitionError> {
    return checkDefinition(definition, [], "draft").map(() => ({
      ...definition,
      refreshIntervalMinutes: DEFAULT_REFRESH_INTERVAL_MINUTES,
      indexSmoothing: null,
      indexColorStops: null,
      indexLevels: null,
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
   * stops leave the phenomenon without them, which only a draft may be.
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
    // Kept when omitted, so a change of the number of stops must send levels of the new
    // length, or null, with it.
    const levels = settings.indexLevels === undefined ? this.props.indexLevels : settings.indexLevels;
    if (levels !== null && (stops === null || levels.length !== stops.length)) {
      return err(new IndexLevelsMismatchError());
    }
    const noCountryCode = levels === null ? undefined : findWhatsappWithoutCountryCode(levels);
    if (noCountryCode) {
      return err(new WhatsappNumberWithoutCountryCodeError(noCountryCode.level, noCountryCode.contact));
    }
    this.props = {
      ...this.props,
      ...definition,
      refreshIntervalMinutes: settings.refreshIntervalMinutes ?? this.props.refreshIntervalMinutes,
      // Null is a value here: it stops smoothing.
      indexSmoothing: settings.indexSmoothing === undefined ? this.props.indexSmoothing : settings.indexSmoothing && { ...settings.indexSmoothing },
      indexColorStops: stops === null ? null : [...stops],
      indexLevels: levels === null ? null : levels.map((level) => ({ ...level, contacts: level.contacts.map((contact) => ({ ...contact })) })),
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

function checkDefinition(
  definition: PhenomenonDefinition,
  saved: readonly Characteristic[],
  status: PhenomenonStatus,
): Result<void, PhenomenonDefinitionError> {
  return checkCharacteristics(definition.characteristics, saved).andThen(() =>
    checkWeightingFunction(definition.weightingFunction, definition.characteristics, { complete: status !== "draft" }),
  );
}

/** The first WhatsApp contact whose number has no country code, as positions, or undefined. */
function findWhatsappWithoutCountryCode(levels: readonly IndexLevel[]): { level: number; contact: number } | undefined {
  for (const [level, { contacts }] of levels.entries()) {
    const contact = contacts.findIndex((candidate) => candidate.channel === "whatsapp" && !candidate.number.startsWith("+"));
    if (contact !== -1) {
      return { level, contact };
    }
  }
  return undefined;
}
