import type { Selectable } from "kysely";
import type { Schemas } from "../../libs/api/contract.js";
import type { PhenomenonTable } from "../../libs/db/database.js";
import type { Characteristic } from "./domain/characteristic.js";
import { type FormalComplaint, type IndexSmoothing, type NotificationSettings, Phenomenon, type PhenomenonDefinition } from "./domain/phenomenon.entity.js";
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

/** A formal complaint from a request, rebuilt field by field and trimmed. Undefined when omitted. */
export function formalComplaintFromRequest(body: Schemas["FormalComplaint"] | undefined): FormalComplaint | undefined {
  return (
    body && {
      message: body.message.trim(),
      contacts: body.contacts.map((contact) => ({
        label: contact.label.trim(),
        phones: contact.phones.map((phone) => phone.trim()),
        emails: contact.emails.map((email) => email.trim()),
      })),
    }
  );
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
    notifications: notificationsFromRow(row),
    // Only ever written from a checked domain value.
    formalComplaint: row.formal_complaint as FormalComplaint,
    revision: row.revision,
    mapRevision: row.map_revision,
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
    notifications: notificationsFromRow(row),
    formalComplaint: row.formal_complaint as Schemas["FormalComplaint"],
    status: row.status,
    revision: row.revision,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/**
 * Notification settings from a request, rebuilt field by field like the definition, so that
 * extra properties are not stored. Omitted stays undefined, so the current ones are kept.
 */
export function notificationsFromRequest(
  input: Schemas["NotificationSettings"] | null | undefined,
): NotificationSettings | null | undefined {
  return (
    input && {
      threshold: input.threshold,
      windowMinutes: input.windowMinutes,
      ...(input.floorStop !== undefined && { floorStop: input.floorStop }),
    }
  );
}

/** The notification settings stored in a row, or null when there are none. Threshold and window are null together. */
function notificationsFromRow(row: PhenomenonRow): NotificationSettings | null {
  return row.notification_threshold === null || row.notification_window_minutes === null
    ? null
    : {
        threshold: row.notification_threshold,
        windowMinutes: row.notification_window_minutes,
        ...(row.notification_floor_stop !== null && { floorStop: row.notification_floor_stop }),
      };
}

/** The smoothing stored in a row, or null when it is not smoothed. Both columns are null or neither is. */
function smoothingFromRow(row: PhenomenonRow): IndexSmoothing | null {
  return row.index_half_life_minutes === null || row.index_rest_value === null
    ? null
    : { halfLifeMinutes: row.index_half_life_minutes, restValue: row.index_rest_value };
}
