/**
 * When a region's index worsened enough to tell its subscribers. See ADR 0029 in the system
 * repository. Pure: what to compare is read from the database, what to do here.
 */

/** A phenomenon's notification settings, as #30 stores them. */
export interface AlertSettings {
  /** How much the index must worsen, in its units. Greater than 0. */
  threshold: number;
  windowMinutes: number;
  /** A position of the color stops; absent for none. */
  floorStop?: number;
}

/**
 * The per-region state the glossary calls an index alert: the value and time the region was
 * last notified at. Only one recorded under the snapshot's partition version and weighting key
 * is passed in: any other counts as none.
 */
export interface RegionAlertState {
  notifiedValue: number;
  notifiedAt: Date;
}

/** What a check knows of one region with an index in the new snapshot. */
export interface RegionReading {
  regionId: number;
  newValue: number;
  /** The lowest and highest value of the comparable snapshots in the window; none, no reading. */
  lowest: number;
  highest: number;
  state?: RegionAlertState;
}

/** One region found worse in one snapshot. The previous value is the baseline it met the rule against. */
export interface SnapshotAlert {
  regionId: number;
  previousValue: number;
  newValue: number;
}

/** 1 when a higher index is worse, -1 when a lower one is: towards the last color stop. */
export type WorseDirection = 1 | -1;

export function worseDirection(stops: readonly number[]): WorseDirection {
  return (stops.at(-1) as number) > (stops[0] as number) ? 1 : -1;
}

/**
 * The regions of the new snapshot that worsened. A region worsened when its new value is worse
 * than the best of the window by at least the threshold, and is at or beyond the floor stop when
 * there is one. One already notified under the same partition and key is notified again only
 * once it worsens by the threshold beyond the value it was notified at, or a whole window after.
 */
export function detectAlerts(
  readings: readonly RegionReading[],
  { settings, stops, computedAt }: { settings: AlertSettings; stops: readonly number[]; computedAt: Date },
): SnapshotAlert[] {
  const direction = worseDirection(stops);
  // How far `to` is beyond `from`, towards worse.
  const worsening = (from: number, to: number) => direction * (to - from);
  const floor = settings.floorStop === undefined ? undefined : stops[settings.floorStop];
  if (settings.floorStop !== undefined && floor === undefined) {
    // Saving the definition refuses a floor that is not a stop, so this is never reached; if it
    // were, notifying nothing is safer than notifying without the floor the admin chose.
    return [];
  }
  const windowMs = settings.windowMinutes * 60_000;

  const alerts: SnapshotAlert[] = [];
  for (const { regionId, newValue, lowest, highest, state } of readings) {
    const best = direction === 1 ? lowest : highest;
    if (worsening(best, newValue) < settings.threshold) {
      continue;
    }
    if (floor !== undefined && worsening(floor, newValue) < 0) {
      continue;
    }
    if (
      state !== undefined &&
      worsening(state.notifiedValue, newValue) < settings.threshold &&
      computedAt.getTime() - state.notifiedAt.getTime() < windowMs
    ) {
      continue;
    }
    alerts.push({ regionId, previousValue: best, newValue });
  }
  return alerts;
}

/**
 * The worst first: the furthest towards the last stop, then the one that worsened most, then by
 * region id so the order is stable.
 */
export function worstFirst<T extends SnapshotAlert>(alerts: readonly T[], direction: WorseDirection): T[] {
  return [...alerts].sort(
    (a, b) =>
      direction * (b.newValue - a.newValue) ||
      direction * (b.newValue - b.previousValue) - direction * (a.newValue - a.previousValue) ||
      a.regionId - b.regionId,
  );
}
