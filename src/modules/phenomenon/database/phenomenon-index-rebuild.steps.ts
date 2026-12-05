const dayMs = 86_400_000;
const minuteMs = 60_000;

/** The offset from UTC of `timeZone` at `instant`, in milliseconds. */
function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const part = (type: string) => Number(parts.find((candidate) => candidate.type === type)?.value);
  const asUtc = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** The instant a `YYYY-MM-DD` day starts in `timeZone`. */
export function startOfDay(day: string, timeZone: string): Date {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const local = Date.UTC(year, month - 1, date);
  // The offset is the one at the start of the day, so look it up twice: once for a guess.
  const guess = local - zoneOffsetMs(local, timeZone);
  return new Date(local - zoneOffsetMs(guess, timeZone));
}

/** The `YYYY-MM-DD` day after `day`. */
export function nextDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date) + dayMs).toISOString().slice(0, 10);
}

export interface RebuildPlan {
  /** The first day the rebuild covers, `YYYY-MM-DD` in `timeZone`. */
  fromDate: string;
  /** The instant the plan is made. No step is at or after it: the last one to now is the swap's. */
  now: Date;
  refreshIntervalMinutes: number;
  timeZone: string;
  /** How many days back every step is kept; before that, one per day. */
  wholeDays: number;
}

/**
 * The instants the history is recomputed at, oldest first (ADR 0032): the end of every day
 * before the last `wholeDays` days, then one every refresh interval within them, counted from
 * the last of the daily ones or, with none, from the start of the first day.
 */
export function planRebuildSteps({ fromDate, now, refreshIntervalMinutes, timeZone, wholeDays }: RebuildPlan): Date[] {
  const cutoff = now.getTime() - wholeDays * dayMs;
  const steps: number[] = [];
  let day = fromDate;
  for (;;) {
    const end = startOfDay(nextDay(day), timeZone).getTime();
    if (end > cutoff || end >= now.getTime()) {
      break;
    }
    steps.push(end);
    day = nextDay(day);
  }
  const interval = refreshIntervalMinutes * minuteMs;
  const base = steps.at(-1) ?? startOfDay(fromDate, timeZone).getTime();
  // The first multiple of the interval from the base that is inside the last days.
  let instant = base + interval * Math.max(1, Math.floor((cutoff - base) / interval) + 1);
  while (instant < now.getTime()) {
    steps.push(instant);
    instant += interval;
  }
  return steps.map((step) => new Date(step));
}

/**
 * The share of the previous values a smoothed index keeps after `elapsedMs`: half per
 * half-life. The same formula the live computation runs in SQL (ADR 0021).
 */
export function keptShare(elapsedMs: number, halfLifeMinutes: number): number {
  return 0.5 ** (Math.max(0, elapsedMs) / (halfLifeMinutes * minuteMs));
}

/**
 * Blends the values computed from the reports of one step into the previous values, region by
 * region, as the live computation does (ADR 0021, ADR 0024): a region with no previous value
 * takes the new one, and otherwise an undefined new value is taken as the rest value.
 */
export function blendValues(previous: readonly (number | null)[], computed: readonly (number | null)[], share: number, restValue: number): (number | null)[] {
  return computed.map((value, index) => {
    const before = previous[index] ?? null;
    return before === null ? value : (1 - share) * (value ?? restValue) + share * before;
  });
}
