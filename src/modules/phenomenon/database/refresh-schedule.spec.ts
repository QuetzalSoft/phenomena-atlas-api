import { describe, expect, it } from "vitest";
import { intervalOf, planReconciliation, refreshRule } from "./refresh-schedule.js";

describe("refreshRule", () => {
  it("recurs every interval from one interval after now, on the minute", () => {
    expect(refreshRule(90, new Date("2026-11-30T10:17:42.123Z"))).toBe("DTSTART:20261130T114700Z\nRRULE:FREQ=MINUTELY;INTERVAL=90");
  });

  it("writes the longest interval, 30 days, in minutes", () => {
    expect(refreshRule(43_200, new Date("2026-11-30T10:17:00Z"))).toBe("DTSTART:20261230T101700Z\nRRULE:FREQ=MINUTELY;INTERVAL=43200");
  });
});

describe("intervalOf", () => {
  it("reads back the interval of a rule refreshRule wrote", () => {
    expect(intervalOf(refreshRule(5, new Date()))).toBe(5);
  });

  it("gives undefined for any other expression", () => {
    expect(intervalOf("*/5 * * * *")).toBeUndefined();
    expect(intervalOf("RRULE:FREQ=HOURLY;INTERVAL=1")).toBeUndefined();
  });
});

describe("planReconciliation", () => {
  const rule = (minutes: number) => refreshRule(minutes, new Date("2026-11-30T10:00:00Z"));

  it("schedules the published phenomena that have no schedule", () => {
    expect(planReconciliation([], [{ id: 1, refreshIntervalMinutes: 60 }])).toEqual({
      schedule: [{ id: 1, refreshIntervalMinutes: 60 }],
      unschedule: [],
    });
  });

  it("replaces a schedule at another interval", () => {
    expect(planReconciliation([{ key: "1", rule: rule(30) }], [{ id: 1, refreshIntervalMinutes: 60 }]).schedule).toEqual([
      { id: 1, refreshIntervalMinutes: 60 },
    ]);
  });

  it("leaves a matching schedule alone", () => {
    expect(planReconciliation([{ key: "1", rule: rule(60) }], [{ id: 1, refreshIntervalMinutes: 60 }])).toEqual({ schedule: [], unschedule: [] });
  });

  it("removes the schedules of phenomena that are no longer published", () => {
    expect(planReconciliation([{ key: "1", rule: rule(60) }, { key: "2", rule: rule(60) }], [{ id: 2, refreshIntervalMinutes: 60 }]).unschedule).toEqual(["1"]);
  });
});
