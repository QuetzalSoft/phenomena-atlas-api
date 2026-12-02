import { err, ok, type Result } from "neverthrow";
import { type Characteristic, checkCharacteristics } from "./characteristic.js";
import {
  IncompleteWeightingFunctionError,
  InvalidStatusTransitionError,
  type PhenomenonDefinitionError,
  PhenomenonNotDraftError,
  PhenomenonRevisionConflictError,
  PhenomenonWithoutCategoryError,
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

/**
 * How a phenomenon's index is recomputed. Not part of the definition an admin sends on
 * creation, so a new phenomenon always starts with the defaults. Their ranges are checked by
 * the contract and the database, not here.
 */
export interface IndexSettings {
  /** In whole minutes. ADR 0015. */
  refreshIntervalMinutes: number;
  /** How much of the previous index each computation keeps, in percent; null when not smoothed. ADR 0021. */
  previousIndexWeightPercent: number | null;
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
      previousIndexWeightPercent: null,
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
   * a client that does not know about them cannot reset them. A null category leaves the
   * phenomenon without one, which only a draft may be.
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
    this.props = {
      ...this.props,
      ...definition,
      refreshIntervalMinutes: settings.refreshIntervalMinutes ?? this.props.refreshIntervalMinutes,
      // Null is a value here: it stops smoothing.
      previousIndexWeightPercent:
        settings.previousIndexWeightPercent === undefined ? this.props.previousIndexWeightPercent : settings.previousIndexWeightPercent,
      categoryId: category,
      revision: this.props.revision + 1,
    };
    return ok(undefined);
  }

  /**
   * Publishes, archives or republishes. Publishing needs a function with no blank and a
   * category. Archiving does not, so that a phenomenon published before categories existed
   * can still be archived.
   */
  changeStatus(
    status: PhenomenonStatus,
    baseRevision: number,
  ): Result<
    void,
    PhenomenonRevisionConflictError | InvalidStatusTransitionError | IncompleteWeightingFunctionError | PhenomenonWithoutCategoryError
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
    this.props = { ...this.props, status, revision: this.props.revision + 1 };
    return ok(undefined);
  }

  /** Only a draft can be deleted: one ever published may have reports. */
  checkDeletable(): Result<void, PhenomenonNotDraftError> {
    return this.props.status === "draft" ? ok(undefined) : err(new PhenomenonNotDraftError());
  }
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
