import { describe, expect, it } from "vitest";
import { type AlertSettings, detectAlerts, type RegionReading, worseDirection, worstFirst } from "./index-alert-rule.js";

const computedAt = new Date("2026-12-10T12:00:00Z");
const minutesBefore = (minutes: number) => new Date(computedAt.getTime() - minutes * 60_000);
const settings: AlertSettings = { threshold: 2, windowMinutes: 60 };
const rising = [0, 5, 10];
const falling = [10, 5, 0];

const reading = (newValue: number, lowest: number, highest: number, extra: Partial<RegionReading> = {}): RegionReading => ({
  regionId: 1,
  newValue,
  lowest,
  highest,
  ...extra,
});

describe("worseDirection", () => {
  it("is towards the last stop", () => {
    expect(worseDirection(rising)).toBe(1);
    expect(worseDirection(falling)).toBe(-1);
  });
});

describe("detectAlerts", () => {
  it("alerts when the new value is worse than the best of the window by the threshold, with the best as the previous value", () => {
    expect(detectAlerts([reading(4, 1, 3)], { settings, stops: rising, computedAt })).toEqual([{ regionId: 1, previousValue: 1, newValue: 4 }]);
    expect(detectAlerts([reading(2.9, 1, 3)], { settings, stops: rising, computedAt })).toEqual([]);
  });

  it("goes down when the stops decrease", () => {
    expect(detectAlerts([reading(6, 7, 9)], { settings, stops: falling, computedAt })).toEqual([{ regionId: 1, previousValue: 9, newValue: 6 }]);
    expect(detectAlerts([reading(12, 7, 9)], { settings, stops: falling, computedAt })).toEqual([]);
  });

  it("needs the floor stop reached", () => {
    const withFloor = { ...settings, floorStop: 1 };
    expect(detectAlerts([reading(4.9, 0, 0)], { settings: withFloor, stops: rising, computedAt })).toEqual([]);
    expect(detectAlerts([reading(5, 0, 0)], { settings: withFloor, stops: rising, computedAt })).toHaveLength(1);
    expect(detectAlerts([reading(5.1, 10, 10)], { settings: withFloor, stops: falling, computedAt })).toEqual([]);
    expect(detectAlerts([reading(5, 10, 10)], { settings: withFloor, stops: falling, computedAt })).toHaveLength(1);
  });

  it("notifies nothing with a floor that is not a stop", () => {
    expect(detectAlerts([reading(9, 0, 0)], { settings: { ...settings, floorStop: 3 }, stops: rising, computedAt })).toEqual([]);
  });

  it("notifies a region again only past the threshold beyond its notified value, or a whole window later", () => {
    const state = (notifiedValue: number, minutes: number) => ({ state: { notifiedValue, notifiedAt: minutesBefore(minutes) } });
    expect(detectAlerts([reading(5, 0, 4, state(4, 10))], { settings, stops: rising, computedAt })).toEqual([]);
    expect(detectAlerts([reading(6, 0, 4, state(4, 10))], { settings, stops: rising, computedAt })).toEqual([{ regionId: 1, previousValue: 0, newValue: 6 }]);
    expect(detectAlerts([reading(5, 0, 4, state(4, 60))], { settings, stops: rising, computedAt })).toHaveLength(1);
  });
});

describe("worstFirst", () => {
  it("puts the furthest towards the last stop first, then the one that worsened most, then by region", () => {
    const alerts = [
      { regionId: 1, previousValue: 0, newValue: 5 },
      { regionId: 2, previousValue: 4, newValue: 8 },
      { regionId: 3, previousValue: 1, newValue: 5 },
      { regionId: 4, previousValue: 0, newValue: 5 },
    ];
    expect(worstFirst(alerts, 1).map((alert) => alert.regionId)).toEqual([2, 1, 4, 3]);
    expect(worstFirst(alerts, -1).map((alert) => alert.regionId)).toEqual([3, 1, 4, 2]);
  });
});
