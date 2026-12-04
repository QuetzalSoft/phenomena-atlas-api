import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildUnsubscribeToken, checkUnsubscribeToken, newSubscriptionNonce, subscriptionIdOfToken } from "./unsubscribe-token.js";

const secret = "unit-test-secret";
const subscription = { id: 42, nonce: newSubscriptionNonce() };

describe("an unsubscribe token", () => {
  it("is the subscription's id and a signature, fit for a URL as it is", () => {
    const token = buildUnsubscribeToken(secret, subscription);
    expect(token).toMatch(/^42\.[A-Za-z0-9_-]{43}$/);
    expect(encodeURIComponent(token)).toBe(token);
    expect(token.length).toBeLessThanOrEqual(256);
  });

  it("is the same every time for the same subscription and secret, so every mail carries the same link", () => {
    expect(buildUnsubscribeToken(secret, { ...subscription })).toBe(buildUnsubscribeToken(secret, subscription));
  });

  it("names its subscription", () => {
    expect(subscriptionIdOfToken(buildUnsubscribeToken(secret, subscription))).toBe(42);
    expect(subscriptionIdOfToken(buildUnsubscribeToken(secret, { id: 2_147_483_647, nonce: "n".repeat(43) }))).toBe(2_147_483_647);
  });

  it("is accepted for its subscription under its secret", () => {
    expect(checkUnsubscribeToken(secret, buildUnsubscribeToken(secret, subscription), subscription)).toBe(true);
  });

  it("is refused once the subscription has another nonce, as one made again would", () => {
    const token = buildUnsubscribeToken(secret, subscription);
    expect(checkUnsubscribeToken(secret, token, { ...subscription, nonce: newSubscriptionNonce() })).toBe(false);
  });

  it("is refused under another secret, so rotating the secret makes every token useless", () => {
    const token = buildUnsubscribeToken(secret, subscription);
    expect(checkUnsubscribeToken("another-secret", token, subscription)).toBe(false);
  });

  it("is refused for another subscription, even with the same nonce", () => {
    const token = buildUnsubscribeToken(secret, subscription);
    expect(checkUnsubscribeToken(secret, token, { ...subscription, id: 43 })).toBe(false);
    // The signature of 42 moved onto 43.
    const moved = `43.${token.split(".")[1]}`;
    expect(checkUnsubscribeToken(secret, moved, { ...subscription, id: 43 })).toBe(false);
  });

  it("is refused with any character of its signature changed", () => {
    const token = buildUnsubscribeToken(secret, subscription);
    for (let i = token.indexOf(".") + 1; i < token.length; i += 1) {
      const changed = token.slice(0, i) + (token[i] === "A" ? "B" : "A") + token.slice(i + 1);
      expect(checkUnsubscribeToken(secret, changed, subscription)).toBe(false);
    }
  });

  it("cannot be made from what the database stores alone: it is not a hash of the id and the nonce", () => {
    const token = buildUnsubscribeToken(secret, subscription);
    const unkeyed = createHmac("sha256", "").update(`${subscription.id}:${subscription.nonce}`).digest("base64url");
    expect(token).not.toBe(`42.${unkeyed}`);
    expect(checkUnsubscribeToken(secret, `42.${unkeyed}`, subscription)).toBe(false);
  });

  it("names nothing when it is not a token, or names an id the database cannot hold", () => {
    const signature = buildUnsubscribeToken(secret, subscription).split(".")[1] as string;
    for (const token of ["", "42", "42.", `.${signature}`, `0.${signature}`, `042.${signature}`, `-1.${signature}`, `4.2.${signature}`, `42.${signature}=`, `42.${signature.slice(1)}`, `2147483648.${signature}`, `42 .${signature}`]) {
      expect(subscriptionIdOfToken(token)).toBeUndefined();
      expect(checkUnsubscribeToken(secret, token, subscription)).toBe(false);
    }
  });
});

describe("a subscription's nonce", () => {
  it("is 32 random bytes in base64url, different every time", () => {
    const nonces = new Set(Array.from({ length: 100 }, newSubscriptionNonce));
    expect(nonces.size).toBe(100);
    for (const nonce of nonces) {
      expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
  });
});
