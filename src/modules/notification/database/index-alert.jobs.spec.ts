import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobQueue } from "../../../libs/jobs/job-queue.js";
import type { NotificationJobOptions } from "../notification.di-tokens.js";
import type { IndexAlertDetector } from "./index-alert-detector.js";
import { IndexAlertJobs } from "./index-alert.jobs.js";
import type { NotificationDeliverer } from "./notification-deliverer.js";

// What the jobs do when notifications are off or the check fails. The rest, against a real
// pg-boss, database and Mailpit, is in tests/index-alerts.e2e-spec.ts.
describe("IndexAlertJobs", () => {
  let errors: string[];
  let checked: number[];
  let delivered: number[];

  beforeEach(() => {
    errors = [];
    checked = [];
    delivered = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      errors.push(String(message));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function jobs(enabled: boolean, check: (snapshotId: number) => Promise<void> = (id) => Promise.resolve(void checked.push(id))) {
    return new IndexAlertJobs(
      {} as JobQueue,
      { check: (_: number, snapshotId: number) => check(snapshotId) } as unknown as IndexAlertDetector,
      { deliver: (snapshotId: number) => Promise.resolve(void delivered.push(snapshotId)) } as unknown as NotificationDeliverer,
      { enabled } as NotificationJobOptions,
    );
  }

  it("completes both jobs without doing anything while notifications are off", async () => {
    const off = jobs(false);
    await off.check({ phenomenonId: 1, snapshotId: 2 });
    await off.deliver(2);
    expect([checked, delivered]).toEqual([[], []]);
  });

  it("checks and delivers while notifications are on", async () => {
    const on = jobs(true);
    await on.check({ phenomenonId: 1, snapshotId: 2 });
    await on.deliver(2);
    expect([checked, delivered]).toEqual([[2], [2]]);
  });

  it("logs a failed check and fails the job, so pg-boss retries it", async () => {
    await expect(jobs(true, () => Promise.reject(new Error("lock timeout"))).check({ phenomenonId: 1, snapshotId: 2 })).rejects.toThrow(
      "lock timeout",
    );
    expect(errors).toEqual(["Checking snapshot 2 of phenomenon 1 failed: lock timeout"]);
  });
});
