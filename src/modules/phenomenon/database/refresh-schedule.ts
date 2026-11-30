// How a phenomenon's refresh interval becomes a pg-boss schedule, and how the schedules are kept
// in line with the published phenomena. See ADR 0018 in the system repository.

/**
 * A recurrence rule for every `minutes`, whose first occurrence is one interval after `from`,
 * on the minute. Publishing already queues a computation, so the schedule starts after it.
 */
export function refreshRule(minutes: number, from: Date): string {
  const start = new Date((Math.floor(from.getTime() / 60_000) + minutes) * 60_000);
  return `DTSTART:${basicFormat(start)}\nRRULE:FREQ=MINUTELY;INTERVAL=${minutes}`;
}

/** The interval in minutes of a rule `refreshRule` wrote, or undefined for any other. */
export function intervalOf(rule: string): number | undefined {
  const match = /^RRULE:FREQ=MINUTELY;INTERVAL=(\d+)$/m.exec(rule);
  return match ? Number(match[1]) : undefined;
}

/** 2026-11-30T10:17:00.000Z as 20261130T101700Z, the UTC form RFC 5545 uses. */
function basicFormat(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

export interface ScheduledRefresh {
  /** The phenomenon's id, as text. */
  key: string;
  rule: string;
}

export interface PublishedRefresh {
  id: number;
  refreshIntervalMinutes: number;
}

export interface Reconciliation {
  /** Published phenomena without a schedule, or with one at another interval. */
  schedule: PublishedRefresh[];
  /** Keys of schedules whose phenomenon is no longer published. */
  unschedule: string[];
}

/**
 * What it takes for the schedules to match the published phenomena. A schedule that already
 * matches is left alone, so its next occurrence and its catch-up after downtime are kept.
 */
export function planReconciliation(schedules: readonly ScheduledRefresh[], published: readonly PublishedRefresh[]): Reconciliation {
  const intervalByKey = new Map(schedules.map((schedule) => [schedule.key, intervalOf(schedule.rule)]));
  const publishedKeys = new Set(published.map((phenomenon) => String(phenomenon.id)));
  return {
    schedule: published.filter((phenomenon) => intervalByKey.get(String(phenomenon.id)) !== phenomenon.refreshIntervalMinutes),
    unschedule: schedules.filter((schedule) => !publishedKeys.has(schedule.key)).map((schedule) => schedule.key),
  };
}
