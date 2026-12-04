import { err, ok, type Result } from "neverthrow";
import { SubscriptionRegionNotFoundError } from "./subscription.errors.js";

/**
 * Which regions of a phenomenon a subscription follows: every one, including those a later
 * partition version adds, or a list of region ids. ADR 0029.
 */
export type SubscriptionRegions = "all" | number[];

/**
 * The regions to store for what an account chose: "all" as it is, or the chosen ids once each,
 * in ascending order. Every chosen id must be in `current`, the ids of the current partition
 * among them; the first that is not is refused, pointing at where the request listed it.
 */
export function checkSubscriptionRegions(
  regions: SubscriptionRegions,
  current: ReadonlySet<number>,
): Result<SubscriptionRegions, SubscriptionRegionNotFoundError> {
  if (regions === "all") {
    return ok("all");
  }
  const missing = regions.findIndex((id) => !current.has(id));
  if (missing !== -1) {
    return err(new SubscriptionRegionNotFoundError({ path: `/regions/${missing}` }));
  }
  return ok(distinctRegionIds(regions));
}

/** Each id once, in ascending order: a region listed twice counts once. */
export function distinctRegionIds(ids: readonly number[]): number[] {
  return [...new Set(ids)].sort((a, b) => a - b);
}
