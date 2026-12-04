import { describe, expect, it } from "vitest";
import { checkSubscriptionRegions } from "./subscription.js";

const current = new Set([1, 2, 3, 5]);
const codeOf = (result: { isErr(): boolean; _unsafeUnwrapErr(): { code: string } }) => (result.isErr() ? result._unsafeUnwrapErr().code : "ok");

describe("the regions of a subscription", () => {
  it("keeps all as all, not as a list, so regions a later partition adds are followed", () => {
    expect(checkSubscriptionRegions("all", new Set())._unsafeUnwrap()).toBe("all");
  });

  it("keeps each chosen region once, in ascending order", () => {
    expect(checkSubscriptionRegions([5, 1, 5, 3, 1], current)._unsafeUnwrap()).toEqual([1, 3, 5]);
  });

  it("refuses a region that is not in the current partition, pointing at where it was listed", () => {
    const result = checkSubscriptionRegions([1, 5, 4, 9], current);
    expect(codeOf(result)).toBe("region_not_found");
    expect(result._unsafeUnwrapErr().details).toEqual({ path: "/regions/2" });
  });

  it("points at the first place a missing region was listed, when it is listed twice", () => {
    expect(checkSubscriptionRegions([1, 9, 2, 9], current)._unsafeUnwrapErr().details).toEqual({ path: "/regions/1" });
  });
});
