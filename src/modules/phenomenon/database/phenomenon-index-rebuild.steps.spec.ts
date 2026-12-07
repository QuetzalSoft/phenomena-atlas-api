import { describe, expect, it } from "vitest";
import { blendValues, keptShare, nextDay, planRebuildSteps, startOfDay } from "./phenomenon-index-rebuild.steps.js";

const timeZone = "America/Mexico_City";

describe("startOfDay", () => {
  it("is midnight of the metropolitan area, which is UTC-6", () => {
    expect(startOfDay("2026-12-03", timeZone).toISOString()).toBe("2026-12-03T06:00:00.000Z");
  });
});

describe("nextDay", () => {
  it("crosses months and years", () => {
    expect(nextDay("2026-11-30")).toBe("2026-12-01");
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
  });
});

describe("planRebuildSteps", () => {
  it("plans one step per day before the last whole days and one per interval within them", () => {
    const steps = planRebuildSteps({ fromDate: "2026-11-20", now: new Date("2026-12-04T18:00:00Z"), refreshIntervalMinutes: 60, timeZone, wholeDays: 7 });
    expect(steps).toHaveLength(7 + 167);
    expect(steps[0]?.toISOString()).toBe("2026-11-21T06:00:00.000Z");
    expect(steps[6]?.toISOString()).toBe("2026-11-27T06:00:00.000Z");
    expect(steps[7]?.toISOString()).toBe("2026-11-27T19:00:00.000Z");
    expect(steps.at(-1)?.toISOString()).toBe("2026-12-04T17:00:00.000Z");
  });

  it("starts from the first day when it is within the whole days", () => {
    const steps = planRebuildSteps({ fromDate: "2026-12-03", now: new Date("2026-12-04T18:00:00Z"), refreshIntervalMinutes: 360, timeZone, wholeDays: 7 });
    expect(steps.map((step) => step.toISOString())).toEqual([
      "2026-12-03T12:00:00.000Z",
      "2026-12-03T18:00:00.000Z",
      "2026-12-04T00:00:00.000Z",
      "2026-12-04T06:00:00.000Z",
      "2026-12-04T12:00:00.000Z",
    ]);
  });

  it("plans nothing before the end of the first day", () => {
    const steps = planRebuildSteps({ fromDate: "2026-12-04", now: new Date("2026-12-04T10:00:00Z"), refreshIntervalMinutes: 720, timeZone, wholeDays: 7 });
    expect(steps).toEqual([]);
  });
});

describe("keptShare", () => {
  it("halves per half-life and never goes above one", () => {
    expect(keptShare(60 * 60_000, 60)).toBeCloseTo(0.5);
    expect(keptShare(120 * 60_000, 60)).toBeCloseTo(0.25);
    expect(keptShare(-5, 60)).toBe(1);
  });
});

describe("blendValues", () => {
  it("blends, takes the rest value for an undefined new one and the new value where there was none", () => {
    expect(blendValues([4, 4, null, null], [2, null, 3, null], 0.5, 1)).toEqual([3, 2.5, 3, null]);
  });
});
