import { describe, expect, it } from "vitest";
import type { Characteristic } from "./characteristic.js";
import { type FormalComplaint, type NotificationSettings, Phenomenon, type PhenomenonDefinition, type PhenomenonStatus } from "./phenomenon.entity.js";
import type { WeightingExpression } from "./weighting-expression.js";

const victims: Characteristic = { type: "number", key: "victims", label: "Victims", required: true, retired: false, integer: true, minimum: 0 };
const severity: Characteristic = {
  type: "choice",
  key: "severity",
  label: "Severity",
  required: true,
  retired: false,
  options: [
    { key: "low", label: "Low", weight: 1, retired: false },
    { key: "high", label: "High", weight: 3, retired: false },
  ],
};
const weapon: Characteristic = { type: "boolean", key: "weapon", label: "Weapon involved", required: false, retired: false };
const notes: Characteristic = { type: "text", key: "notes", label: "Notes", required: false, retired: false, maxLength: 500 };

const blank: WeightingExpression = { kind: "blank" };
const population: WeightingExpression = { kind: "population" };
const count: WeightingExpression = { kind: "aggregate", function: "count" };
const sumOf = (key: string): WeightingExpression => ({ kind: "aggregate", function: "sum", characteristicKey: key });
const divide = (left: WeightingExpression, right: WeightingExpression): WeightingExpression => ({ kind: "operation", operator: "divide", left, right });
const add = (left: WeightingExpression, right: WeightingExpression): WeightingExpression => ({ kind: "operation", operator: "add", left, right });

const definition = (overrides: Partial<PhenomenonDefinition> = {}): PhenomenonDefinition => ({
  name: "Gender violence",
  description: "",
  characteristics: [victims, severity, weapon, notes],
  weightingFunction: divide(sumOf("severity"), population),
  ...overrides,
});

// Not the defaults, so that keeping them and resetting them cannot be confused.
const saved = (
  status: PhenomenonStatus = "draft",
  overrides: Partial<PhenomenonDefinition> = {},
  categoryId: number | null = 7,
  indexColorStops: number[] | null = [0, 5, 10],
  notifications: NotificationSettings | null = null,
  formalComplaint: FormalComplaint = { message: "", contacts: [] },
) =>
  Phenomenon.restore({
    id: 1,
    status,
    revision: 3,
    refreshIntervalMinutes: 120,
    indexSmoothing: { halfLifeMinutes: 90, restValue: 0 },
    indexColorStops,
    notifications,
    categoryId,
    formalComplaint,
    mapRevision: 2,
    ...definition(overrides),
  });

const codeOf = (result: { isErr(): boolean; _unsafeUnwrapErr(): { code: string } }) => (result.isErr() ? result._unsafeUnwrapErr().code : "ok");
const errorOf = <E>(result: { _unsafeUnwrapErr(): E }) => result._unsafeUnwrapErr();

describe("a new phenomenon", () => {
  it("accepts a complete definition", () => {
    expect(codeOf(Phenomenon.checkNew(definition()))).toBe("ok");
  });

  it("starts with a refresh interval of 60 minutes and an index that is not smoothed", () => {
    expect(Phenomenon.checkNew(definition())._unsafeUnwrap()).toMatchObject({ refreshIntervalMinutes: 60, indexSmoothing: null });
  });

  it("may start with no characteristics and a blank function", () => {
    expect(codeOf(Phenomenon.checkNew(definition({ characteristics: [], weightingFunction: blank })))).toBe("ok");
  });

  it("refuses two characteristics with the same key, pointing at the second", () => {
    const result = Phenomenon.checkNew(definition({ characteristics: [victims, weapon, { ...weapon, label: "Again" }] }));
    expect(errorOf(result)).toMatchObject({ code: "duplicate_characteristic_key", details: { path: "/characteristics/2/key", key: "weapon" } });
  });

  it("refuses two options of a choice characteristic with the same key", () => {
    const repeated: Characteristic = { ...severity, options: [...severity.options, { key: "low", label: "Lower", weight: 0, retired: false }] };
    const result = Phenomenon.checkNew(definition({ characteristics: [repeated] , weightingFunction: count }));
    expect(errorOf(result)).toMatchObject({ code: "duplicate_choice_option_key", details: { path: "/characteristics/0/options/2/key" } });
  });

  it("refuses a choice characteristic whose options are all retired", () => {
    const retired: Characteristic = { ...severity, options: severity.options.map((option) => ({ ...option, retired: true })) };
    expect(codeOf(Phenomenon.checkNew(definition({ characteristics: [retired], weightingFunction: count })))).toBe("choice_without_options");
  });

  it("refuses a number whose minimum is above its maximum", () => {
    const inverted: Characteristic = { ...victims, minimum: 10, maximum: 1 };
    expect(codeOf(Phenomenon.checkNew(definition({ characteristics: [inverted], weightingFunction: count })))).toBe("invalid_number_range");
  });
});

describe("the weighting function", () => {
  const check = (weightingFunction: WeightingExpression) => Phenomenon.checkNew(definition({ weightingFunction }));

  it("aggregates numbers, yes/no and choices", () => {
    expect(codeOf(check(add(add(sumOf("victims"), sumOf("weapon")), sumOf("severity"))))).toBe("ok");
  });

  it("refuses a key no characteristic has, pointing at the node", () => {
    expect(errorOf(check(divide(population, sumOf("ghost"))))).toMatchObject({
      code: "unknown_characteristic",
      details: { path: "/weightingFunction/right/characteristicKey", key: "ghost" },
    });
  });

  it("refuses to aggregate text or dates", () => {
    expect(codeOf(check(sumOf("notes")))).toBe("characteristic_not_aggregable");
  });

  it("refuses a retired characteristic", () => {
    const result = Phenomenon.checkNew(definition({ characteristics: [{ ...victims, retired: true }], weightingFunction: sumOf("victims") }));
    expect(codeOf(result)).toBe("characteristic_retired");
  });

  it("refuses count with a characteristic and sum without one", () => {
    expect(codeOf(check({ kind: "aggregate", function: "count", characteristicKey: "victims" }))).toBe("invalid_aggregate");
    expect(codeOf(check({ kind: "aggregate", function: "sum" }))).toBe("invalid_aggregate");
  });

  it("refuses more than 100 nodes or 20 levels", () => {
    let deep: WeightingExpression = population;
    for (let level = 1; level < 20; level += 1) {
      deep = add(deep, population);
    }
    expect(codeOf(check(deep))).toBe("ok");
    expect(codeOf(check(add(deep, population)))).toBe("weighting_function_too_large");

    const wide = (levels: number): WeightingExpression => (levels === 0 ? population : add(wide(levels - 1), wide(levels - 1)));
    expect(codeOf(check(wide(5)))).toBe("ok"); // 63 nodes
    expect(codeOf(check(wide(6)))).toBe("weighting_function_too_large"); // 127 nodes
  });
});

describe("redefining a phenomenon", () => {
  it("increases the revision", () => {
    const phenomenon = saved();
    expect(codeOf(phenomenon.redefine(definition({ name: "Renamed" }), 3))).toBe("ok");
    expect(phenomenon.toProps()).toMatchObject({ name: "Renamed", revision: 4 });
  });

  it("refuses a change made against an older revision", () => {
    expect(codeOf(saved().redefine(definition(), 2))).toBe("phenomenon_revision_conflict");
  });

  it("keeps the index settings when none is given", () => {
    const phenomenon = saved();
    expect(codeOf(phenomenon.redefine(definition(), 3))).toBe("ok");
    expect(phenomenon.toProps()).toMatchObject({ refreshIntervalMinutes: 120, indexSmoothing: { halfLifeMinutes: 90, restValue: 0 }, revision: 4 });
  });

  it("changes the index settings that are given, keeping the others, increasing the revision once", () => {
    const interval = saved();
    expect(codeOf(interval.redefine(definition(), 3, { refreshIntervalMinutes: 15 }))).toBe("ok");
    expect(interval.toProps()).toMatchObject({ refreshIntervalMinutes: 15, indexSmoothing: { halfLifeMinutes: 90, restValue: 0 }, revision: 4 });

    const smoothing = saved();
    expect(codeOf(smoothing.redefine(definition(), 3, { indexSmoothing: { halfLifeMinutes: 1440, restValue: 2.5 } }))).toBe("ok");
    expect(smoothing.toProps()).toMatchObject({ refreshIntervalMinutes: 120, indexSmoothing: { halfLifeMinutes: 1440, restValue: 2.5 }, revision: 4 });
  });

  it("stops smoothing when the smoothing is null", () => {
    const phenomenon = saved();
    expect(codeOf(phenomenon.redefine(definition(), 3, { indexSmoothing: null }))).toBe("ok");
    expect(phenomenon.toProps()).toMatchObject({ indexSmoothing: null, revision: 4 });
  });

  it("refuses new index settings made against an older revision, keeping the current ones", () => {
    const phenomenon = saved();
    expect(codeOf(phenomenon.redefine(definition(), 2, { refreshIntervalMinutes: 15, indexSmoothing: { halfLifeMinutes: 5, restValue: 1 } }))).toBe(
      "phenomenon_revision_conflict",
    );
    expect(phenomenon.toProps()).toMatchObject({ refreshIntervalMinutes: 120, indexSmoothing: { halfLifeMinutes: 90, restValue: 0 }, revision: 3 });
  });

  it("refuses to remove a saved characteristic", () => {
    const result = saved().redefine(definition({ characteristics: [victims, severity, notes] }), 3);
    expect(errorOf(result)).toMatchObject({ code: "characteristic_removed", details: { key: "weapon" } });
  });

  it("refuses to change a saved characteristic's type", () => {
    const changed: Characteristic = { type: "number", key: "weapon", label: "Weapons", required: false, retired: false, integer: true };
    const result = saved().redefine(definition({ characteristics: [victims, severity, changed, notes] }), 3);
    expect(errorOf(result)).toMatchObject({ code: "characteristic_type_changed", details: { path: "/characteristics/2/type" } });
  });

  it("refuses to remove a saved choice option", () => {
    const fewer: Characteristic = { ...severity, options: [severity.options[1] as never] };
    expect(codeOf(saved().redefine(definition({ characteristics: [victims, fewer, weapon, notes] }), 3))).toBe("choice_option_removed");
  });

  it("lets characteristics be added, reordered, retired and reweighted", () => {
    const reweighted: Characteristic = { ...severity, options: severity.options.map((option) => ({ ...option, weight: option.weight * 2 })) };
    const added: Characteristic = { type: "date", key: "occurred_on", label: "Date", required: false, retired: false };
    const result = saved().redefine(definition({ characteristics: [added, { ...weapon, retired: true }, reweighted, notes, victims] }), 3);
    expect(codeOf(result)).toBe("ok");
  });

  it("allows a blank only in a draft", () => {
    expect(codeOf(saved("draft").redefine(definition({ weightingFunction: blank }), 3))).toBe("ok");
    const result = saved("published").redefine(definition({ weightingFunction: divide(count, blank) }), 3);
    expect(errorOf(result)).toMatchObject({ code: "incomplete_weighting_function", details: { path: "/weightingFunction/right" } });
    expect(codeOf(saved("archived").redefine(definition({ weightingFunction: blank }), 3))).toBe("incomplete_weighting_function");
  });
});

describe("the status of a phenomenon", () => {
  it("goes from draft to published to archived and back to published", () => {
    const phenomenon = saved("draft");
    expect(codeOf(phenomenon.changeStatus("published", 3))).toBe("ok");
    expect(codeOf(phenomenon.changeStatus("archived", 4))).toBe("ok");
    expect(codeOf(phenomenon.changeStatus("published", 5))).toBe("ok");
    expect(phenomenon.toProps()).toMatchObject({ status: "published", revision: 6 });
  });

  it("never goes back to draft, and a draft is never archived", () => {
    expect(codeOf(saved("published").changeStatus("draft", 3))).toBe("invalid_status_transition");
    expect(codeOf(saved("archived").changeStatus("draft", 3))).toBe("invalid_status_transition");
    expect(codeOf(saved("draft").changeStatus("archived", 3))).toBe("invalid_status_transition");
    expect(codeOf(saved("published").changeStatus("published", 3))).toBe("invalid_status_transition");
  });

  it("refuses to publish a function with a blank", () => {
    expect(errorOf(saved("draft", { weightingFunction: add(count, blank) }).changeStatus("published", 3))).toMatchObject({
      code: "incomplete_weighting_function",
      details: { path: "/weightingFunction/right" },
    });
  });

  it("refuses a change made against an older revision", () => {
    expect(codeOf(saved("draft").changeStatus("published", 1))).toBe("phenomenon_revision_conflict");
  });

  it("lets only a draft be deleted", () => {
    expect(codeOf(saved("draft").checkDeletable())).toBe("ok");
    expect(codeOf(saved("published").checkDeletable())).toBe("phenomenon_not_draft");
    expect(codeOf(saved("archived").checkDeletable())).toBe("phenomenon_not_draft");
  });
});

describe("the category of a phenomenon", () => {
  it("may be missing on a new draft, or given", () => {
    expect(Phenomenon.checkNew(definition())._unsafeUnwrap()).toMatchObject({ categoryId: null });
    expect(Phenomenon.checkNew(definition(), 4)._unsafeUnwrap()).toMatchObject({ categoryId: 4 });
  });

  it("is kept when a change leaves it out, replaced when given and cleared with null on a draft", () => {
    const kept = saved("published");
    expect(codeOf(kept.redefine(definition(), 3))).toBe("ok");
    expect(kept.toProps().categoryId).toBe(7);

    const moved = saved("published");
    expect(codeOf(moved.redefine(definition(), 3, undefined, 9))).toBe("ok");
    expect(moved.toProps().categoryId).toBe(9);

    const cleared = saved("draft");
    expect(codeOf(cleared.redefine(definition(), 3, undefined, null))).toBe("ok");
    expect(cleared.toProps().categoryId).toBeNull();
  });

  it("cannot be cleared on a published or archived phenomenon", () => {
    for (const status of ["published", "archived"] as const) {
      expect(errorOf(saved(status).redefine(definition(), 3, undefined, null))).toMatchObject({
        code: "phenomenon_without_category",
        details: { path: "/categoryId" },
      });
    }
  });

  it("must be given before a phenomenon saved without one is saved again, unless it is a draft", () => {
    expect(codeOf(saved("published", {}, null).redefine(definition(), 3))).toBe("phenomenon_without_category");
    expect(codeOf(saved("published", {}, null).redefine(definition(), 3, undefined, 2))).toBe("ok");
    expect(codeOf(saved("draft", {}, null).redefine(definition(), 3))).toBe("ok");
  });

  it("is needed to publish, not to archive", () => {
    expect(codeOf(saved("draft", {}, null).changeStatus("published", 3))).toBe("phenomenon_without_category");
    expect(codeOf(saved("archived", {}, null).changeStatus("published", 3))).toBe("phenomenon_without_category");
    expect(codeOf(saved("published", {}, null).changeStatus("archived", 3))).toBe("ok");
  });
});

describe("the index color stops of a phenomenon", () => {
  it("start missing on a new draft", () => {
    expect(Phenomenon.checkNew(definition())._unsafeUnwrap()).toMatchObject({ indexColorStops: null });
  });

  it("are kept when a change leaves them out, and replaced when given", () => {
    const kept = saved("published");
    expect(codeOf(kept.redefine(definition(), 3))).toBe("ok");
    expect(kept.toProps().indexColorStops).toEqual([0, 5, 10]);

    const replaced = saved("published");
    expect(codeOf(replaced.redefine(definition(), 3, { indexColorStops: [-2.5, 1e6] }))).toBe("ok");
    expect(replaced.toProps()).toMatchObject({ indexColorStops: [-2.5, 1e6], refreshIntervalMinutes: 120, revision: 4 });
  });

  it("may decrease, when a higher index is better", () => {
    const phenomenon = saved();
    expect(codeOf(phenomenon.redefine(definition(), 3, { indexColorStops: [100, 80, 50] }))).toBe("ok");
    expect(phenomenon.toProps().indexColorStops).toEqual([100, 80, 50]);
  });

  it("refuses stops that repeat a value or change direction, keeping the current ones", () => {
    for (const stops of [
      [1, 1],
      [0, 5, 5, 10],
      [0, 10, 5],
      [10, 0, 5],
    ]) {
      const phenomenon = saved();
      expect(errorOf(phenomenon.redefine(definition(), 3, { indexColorStops: stops }))).toMatchObject({
        code: "invalid_index_color_stops",
        details: { path: "/indexColorStops" },
      });
      expect(phenomenon.toProps()).toMatchObject({ indexColorStops: [0, 5, 10], revision: 3 });
    }
  });

  it("can be cleared with null only on a draft", () => {
    const draft = saved("draft");
    expect(codeOf(draft.redefine(definition(), 3, { indexColorStops: null }))).toBe("ok");
    expect(draft.toProps().indexColorStops).toBeNull();
    for (const status of ["published", "archived"] as const) {
      expect(errorOf(saved(status).redefine(definition(), 3, { indexColorStops: null }))).toMatchObject({
        code: "phenomenon_without_index_color_stops",
        details: { path: "/indexColorStops" },
      });
    }
  });

  it("must be given before a phenomenon saved without them is saved again, unless it is a draft", () => {
    expect(codeOf(saved("published", {}, 7, null).redefine(definition(), 3))).toBe("phenomenon_without_index_color_stops");
    expect(codeOf(saved("published", {}, 7, null).redefine(definition(), 3, { indexColorStops: [0, 1] }))).toBe("ok");
    expect(codeOf(saved("draft", {}, 7, null).redefine(definition(), 3))).toBe("ok");
  });

  it("are needed to publish, not to archive", () => {
    expect(codeOf(saved("draft", {}, 7, null).changeStatus("published", 3))).toBe("phenomenon_without_index_color_stops");
    expect(codeOf(saved("archived", {}, 7, null).changeStatus("published", 3))).toBe("phenomenon_without_index_color_stops");
    expect(codeOf(saved("published", {}, 7, null).changeStatus("archived", 3))).toBe("ok");
  });
});

describe("the notification settings of a phenomenon", () => {
  // The refresh interval of `saved` is 120 minutes and its stops are [0, 5, 10].
  const notifications: NotificationSettings = { threshold: 2.5, windowMinutes: 240, floorStop: 1 };
  const notified = (status: PhenomenonStatus = "published", stops: number[] | null = [0, 5, 10]) => saved(status, {}, 7, stops, notifications);

  it("start missing on a new draft, and cannot be set on creation", () => {
    const withNotifications = { ...definition(), notifications } as PhenomenonDefinition;
    expect(Phenomenon.checkNew(withNotifications)._unsafeUnwrap()).toMatchObject({ notifications: null });
  });

  it("are kept when a change leaves them out", () => {
    const phenomenon = notified();
    expect(codeOf(phenomenon.redefine(definition({ name: "Renamed" }), 3, { refreshIntervalMinutes: 240, indexColorStops: [0, 1] }))).toBe("ok");
    expect(phenomenon.toProps()).toMatchObject({ notifications, revision: 4 });
  });

  it("are set and replaced when given, with or without a floor, increasing the revision once", () => {
    const set = saved("published");
    expect(codeOf(set.redefine(definition(), 3, { notifications: { threshold: 0.1, windowMinutes: 120 } }))).toBe("ok");
    expect(set.toProps()).toMatchObject({ notifications: { threshold: 0.1, windowMinutes: 120 }, refreshIntervalMinutes: 120, revision: 4 });
    expect(set.toProps().notifications).not.toHaveProperty("floorStop");

    const replaced = notified();
    const next = { threshold: 1e6, windowMinutes: 10080, floorStop: 2 };
    expect(codeOf(replaced.redefine(definition(), 3, { notifications: next }))).toBe("ok");
    expect(replaced.toProps()).toMatchObject({ notifications: next, indexColorStops: [0, 5, 10], revision: 4 });
  });

  it("are turned off with null, on any status", () => {
    for (const status of ["draft", "published", "archived"] as const) {
      const phenomenon = notified(status);
      expect(codeOf(phenomenon.redefine(definition(), 3, { notifications: null }))).toBe("ok");
      expect(phenomenon.toProps()).toMatchObject({ notifications: null, revision: 4 });
    }
  });

  it("are not changed by a change made against an older revision", () => {
    const phenomenon = notified();
    expect(codeOf(phenomenon.redefine(definition(), 2, { notifications: null }))).toBe("phenomenon_revision_conflict");
    expect(phenomenon.toProps()).toMatchObject({ notifications, revision: 3 });
  });

  describe("refuse a window shorter than the refresh interval", () => {
    it("when the window is lowered under the interval, pointing at the window", () => {
      const phenomenon = notified();
      expect(errorOf(phenomenon.redefine(definition(), 3, { notifications: { ...notifications, windowMinutes: 119 } }))).toMatchObject({
        code: "notification_window_too_short",
        details: { path: "/notifications/windowMinutes" },
      });
      expect(phenomenon.toProps()).toMatchObject({ notifications, revision: 3 });
    });

    it("when notifications are turned on with a window under the interval, pointing at the window", () => {
      const result = saved("published").redefine(definition(), 3, { notifications: { threshold: 1, windowMinutes: 60 } });
      expect(errorOf(result)).toMatchObject({ code: "notification_window_too_short", details: { path: "/notifications/windowMinutes" } });
    });

    it("when the interval is raised over a kept window, pointing at the interval", () => {
      for (const sent of [undefined, { ...notifications }]) {
        const phenomenon = notified();
        expect(errorOf(phenomenon.redefine(definition(), 3, { refreshIntervalMinutes: 241, notifications: sent }))).toMatchObject({
          code: "notification_window_too_short",
          details: { path: "/refreshIntervalMinutes" },
        });
        expect(phenomenon.toProps()).toMatchObject({ refreshIntervalMinutes: 120, notifications, revision: 3 });
      }
    });

    it("when the interval is raised and the window moved too, pointing at the window", () => {
      const result = notified().redefine(definition(), 3, { refreshIntervalMinutes: 600, notifications: { ...notifications, windowMinutes: 300 } });
      expect(errorOf(result)).toMatchObject({ code: "notification_window_too_short", details: { path: "/notifications/windowMinutes" } });
    });

    it("but accept a window equal to the interval, and an interval raised as notifications are turned off", () => {
      expect(codeOf(notified().redefine(definition(), 3, { refreshIntervalMinutes: 240 }))).toBe("ok");
      expect(codeOf(notified().redefine(definition(), 3, { notifications: { ...notifications, windowMinutes: 120 } }))).toBe("ok");
      expect(codeOf(notified().redefine(definition(), 3, { refreshIntervalMinutes: 43200, notifications: null }))).toBe("ok");
    });
  });

  describe("refuse a floor that is not the position of a color stop", () => {
    it("when the floor is raised past the last stop, pointing at the floor", () => {
      const phenomenon = notified();
      expect(errorOf(phenomenon.redefine(definition(), 3, { notifications: { ...notifications, floorStop: 3 } }))).toMatchObject({
        code: "invalid_notification_floor",
        details: { path: "/notifications/floorStop" },
      });
      expect(phenomenon.toProps()).toMatchObject({ notifications, revision: 3 });
    });

    it("when the stops are reduced under a kept floor, pointing at the stops", () => {
      const onLastStop = { ...notifications, floorStop: 2 };
      for (const sent of [undefined, { ...onLastStop }]) {
        const phenomenon = saved("published", {}, 7, [0, 5, 10], onLastStop);
        expect(errorOf(phenomenon.redefine(definition(), 3, { indexColorStops: [10, 0], notifications: sent }))).toMatchObject({
          code: "invalid_notification_floor",
          details: { path: "/indexColorStops" },
        });
        expect(phenomenon.toProps()).toMatchObject({ indexColorStops: [0, 5, 10], notifications: onLastStop, revision: 3 });
      }
    });

    it("when a draft's stops are cleared under a kept floor, pointing at the stops", () => {
      const phenomenon = notified("draft");
      expect(errorOf(phenomenon.redefine(definition(), 3, { indexColorStops: null }))).toMatchObject({
        code: "invalid_notification_floor",
        details: { path: "/indexColorStops" },
      });
      expect(phenomenon.toProps()).toMatchObject({ indexColorStops: [0, 5, 10], notifications, revision: 3 });
    });

    it("when the phenomenon has no stops yet, pointing at the floor", () => {
      const draft = saved("draft", {}, 7, null);
      expect(errorOf(draft.redefine(definition(), 3, { notifications: { ...notifications, floorStop: 0 } }))).toMatchObject({
        code: "invalid_notification_floor",
        details: { path: "/notifications/floorStop" },
      });
    });

    it("when the stops and the floor both change, pointing at the floor", () => {
      const result = notified().redefine(definition(), 3, { indexColorStops: [0, 10], notifications: { ...notifications, floorStop: 2 } });
      expect(errorOf(result)).toMatchObject({ code: "invalid_notification_floor", details: { path: "/notifications/floorStop" } });
    });

    it("but accept the first and the last stop, no floor without stops, and fewer stops with a lower floor", () => {
      expect(codeOf(notified().redefine(definition(), 3, { notifications: { ...notifications, floorStop: 0 } }))).toBe("ok");
      expect(codeOf(notified().redefine(definition(), 3, { notifications: { ...notifications, floorStop: 2 } }))).toBe("ok");
      expect(codeOf(saved("draft", {}, 7, null).redefine(definition(), 3, { notifications: { threshold: 1, windowMinutes: 120 } }))).toBe("ok");
      const fewer = notified();
      expect(codeOf(fewer.redefine(definition(), 3, { indexColorStops: [0, 10], notifications: { ...notifications, floorStop: 0 } }))).toBe("ok");
      expect(fewer.toProps()).toMatchObject({ indexColorStops: [0, 10], notifications: { floorStop: 0 }, revision: 4 });
      const cleared = notified("draft");
      expect(codeOf(cleared.redefine(definition(), 3, { indexColorStops: null, notifications: null }))).toBe("ok");
    });
  });
});

describe("the formal complaint of a phenomenon", () => {
  const siapa = { label: "SIAPA", phones: ["073"], emails: ["quejas@siapa.gob.mx"] };
  const complaint = { message: "A report does not replace a complaint.", contacts: [siapa] };

  it("starts empty on a new draft", () => {
    expect(Phenomenon.checkNew(definition())._unsafeUnwrap()).toMatchObject({ formalComplaint: { message: "", contacts: [] } });
  });

  it("is kept when a change leaves it out, and replaced when given", () => {
    const kept = saved("published", {}, 7, [0, 5, 10], null, complaint);
    expect(codeOf(kept.redefine(definition(), 3))).toBe("ok");
    expect(kept.toProps().formalComplaint).toEqual(complaint);

    const replaced = saved("published", {}, 7, [0, 5, 10], null, complaint);
    expect(codeOf(replaced.redefine(definition(), 3, {}, undefined, { message: "", contacts: [] }))).toBe("ok");
    expect(replaced.toProps()).toMatchObject({ formalComplaint: { message: "", contacts: [] }, revision: 4 });
  });

  it("takes contacts with only phones or only emails, but refuses one with neither", () => {
    const phenomenon = saved("published");
    const phoneOnly = { label: "Línea 103", phones: ["103"], emails: [] };
    const emailOnly = { label: "Fiscalía", phones: [], emails: ["denuncias@example.org"] };
    expect(codeOf(phenomenon.redefine(definition(), 3, {}, undefined, { message: "", contacts: [phoneOnly, emailOnly] }))).toBe("ok");
    const result = phenomenon.redefine(definition(), 4, {}, undefined, { message: "", contacts: [phoneOnly, { label: "Nobody", phones: [], emails: [] }] });
    expect(errorOf(result)).toMatchObject({ code: "complaint_contact_without_way", details: { path: "/formalComplaint/contacts/1" } });
    expect(phenomenon.toProps()).toMatchObject({ revision: 4, formalComplaint: { contacts: [phoneOnly, emailOnly] } });
  });

  it("does not change the map when it is all that changed", () => {
    const phenomenon = saved("published");
    expect(codeOf(phenomenon.redefine(definition(), 3, {}, undefined, complaint))).toBe("ok");
    expect(phenomenon.toProps()).toMatchObject({ revision: 4, mapRevision: 2 });
    expect(phenomenon.mapChanged).toBe(false);
  });

  it("does not hide another change made with it, nor settings sent back as they were", () => {
    const resent = saved("published");
    expect(codeOf(resent.redefine(definition(), 3, { refreshIntervalMinutes: 120, indexColorStops: [0, 5, 10] }, 7, complaint))).toBe("ok");
    expect(resent.mapChanged).toBe(false);

    const renamed = saved("published");
    expect(codeOf(renamed.redefine(definition({ name: "Violence" }), 3, {}, undefined, complaint))).toBe("ok");
    expect(renamed.toProps()).toMatchObject({ revision: 4, mapRevision: 4 });
    expect(renamed.mapChanged).toBe(true);
  });

  it("compares characteristics whatever the order of their keys, as they come back from the database", () => {
    const stored = saved("published", { characteristics: [{ retired: false, required: false, label: "Weapon involved", key: "weapon", type: "boolean" }], weightingFunction: count });
    const result = stored.redefine(definition({ characteristics: [weapon], weightingFunction: count }), 3, {}, undefined, complaint);
    expect(codeOf(result)).toBe("ok");
    expect(stored.mapChanged).toBe(false);
  });

  it("moves the map revision with a change of status", () => {
    const phenomenon = saved("published");
    expect(codeOf(phenomenon.changeStatus("archived", 3))).toBe("ok");
    expect(phenomenon.toProps()).toMatchObject({ revision: 4, mapRevision: 4 });
  });
});
