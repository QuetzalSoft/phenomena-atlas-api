import type { Selectable } from "kysely";
import type { Schemas } from "../../libs/api/contract.js";
import type { PhenomenonTable } from "../../libs/db/database.js";
import type { Characteristic } from "./domain/characteristic.js";
import { type IndexLevel, type IndexSmoothing, Phenomenon, type PhenomenonDefinition } from "./domain/phenomenon.entity.js";
import type { WeightingExpression } from "./domain/weighting-expression.js";

export type PhenomenonRow = Selectable<PhenomenonTable>;

/**
 * A definition from a request, rebuilt field by field. The contract's schemas allow extra
 * properties, and this keeps them out of what is stored. The category and the refresh
 * interval are not part of it: each request reads them on its own terms.
 */
export function definitionFromRequest(body: Schemas["PhenomenonDefinitionFields"]): PhenomenonDefinition {
  return {
    name: body.name,
    description: body.description,
    characteristics: body.characteristics.map(characteristicFrom),
    weightingFunction: expressionFrom(body.weightingFunction),
  };
}

function characteristicFrom(input: Schemas["Characteristic"]): Characteristic {
  const fields = {
    key: input.key,
    label: input.label,
    ...(input.description !== undefined && { description: input.description }),
    required: input.required,
    retired: input.retired,
  };
  switch (input.type) {
    case "number":
      return {
        type: "number",
        ...fields,
        integer: input.integer,
        ...(input.minimum !== undefined && { minimum: input.minimum }),
        ...(input.maximum !== undefined && { maximum: input.maximum }),
        ...(input.unit !== undefined && { unit: input.unit }),
      };
    case "boolean":
      return { type: "boolean", ...fields };
    case "choice":
      return {
        type: "choice",
        ...fields,
        options: input.options.map((option) => ({
          key: option.key,
          label: option.label,
          weight: option.weight,
          retired: option.retired,
        })),
      };
    case "text":
      return { type: "text", ...fields, maxLength: input.maxLength };
    case "date":
      return { type: "date", ...fields };
  }
}

function expressionFrom(input: Schemas["WeightingExpression"]): WeightingExpression {
  switch (input.kind) {
    case "number":
      return { kind: "number", value: input.value };
    case "population":
      return { kind: "population" };
    case "blank":
      return { kind: "blank" };
    case "aggregate":
      return {
        kind: "aggregate",
        function: input.function,
        ...(input.characteristicKey !== undefined && { characteristicKey: input.characteristicKey }),
      };
    case "operation":
      return { kind: "operation", operator: input.operator, left: expressionFrom(input.left), right: expressionFrom(input.right) };
  }
}

export function phenomenonFromRow(row: PhenomenonRow): Phenomenon {
  return Phenomenon.restore({
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    // Only ever written from a checked domain definition.
    characteristics: row.characteristics as Characteristic[],
    weightingFunction: row.weighting_function as WeightingExpression,
    refreshIntervalMinutes: row.refresh_interval_minutes,
    categoryId: row.category_id,
    indexSmoothing: smoothingFromRow(row),
    indexColorStops: row.index_color_stops,
    indexLevels: levelsFromRow(row),
    revision: row.revision,
  });
}

/**
 * The contract's Phenomenon. The stored definition was rebuilt field by field on the way in,
 * so it already holds exactly the contract's fields.
 */
export function phenomenonResponse(row: PhenomenonRow): Schemas["Phenomenon"] {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    characteristics: row.characteristics as Schemas["Characteristic"][],
    weightingFunction: row.weighting_function as Schemas["WeightingExpression"],
    ...(row.category_id !== null && { categoryId: row.category_id }),
    refreshIntervalMinutes: row.refresh_interval_minutes,
    indexSmoothing: smoothingFromRow(row),
    indexColorStops: row.index_color_stops,
    indexLevels: levelsFromRow(row),
    status: row.status,
    revision: row.revision,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** The levels stored in a row. Only ever written from checked domain levels. */
function levelsFromRow(row: PhenomenonRow): IndexLevel[] | null {
  return row.index_levels as IndexLevel[] | null;
}

/** Levels from a request, rebuilt field by field so that extra properties are not stored. */
export function levelsFromRequest(levels: Schemas["IndexLevel"][] | null | undefined): IndexLevel[] | null | undefined {
  return (
    levels &&
    levels.map((level) => ({
      name: level.name.trim(),
      recommendation: level.recommendation.trim(),
      contacts: level.contacts.map((contact) => ({ label: contact.label.trim(), channel: contact.channel, number: contact.number })),
    }))
  );
}

/** The smoothing stored in a row, or null when it is not smoothed. Both columns are null or neither is. */
function smoothingFromRow(row: PhenomenonRow): IndexSmoothing | null {
  return row.index_half_life_minutes === null || row.index_rest_value === null
    ? null
    : { halfLifeMinutes: row.index_half_life_minutes, restValue: row.index_rest_value };
}
