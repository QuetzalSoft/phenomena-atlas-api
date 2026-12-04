import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The token of a subscription's unsubscribe link (ADR 0029): its id and an HMAC-SHA256 of the
 * id and the subscription's nonce, keyed with a secret only the API has. Nothing stored in the
 * database is enough to forge one, and deleting the subscription makes it useless, since a new
 * one never has the same id. Rotating the secret makes every token useless.
 *
 * The form is `<id>.<signature>`, the signature in base64url, so it fits a URL as it is.
 */

/** What a token is made from. */
export interface SignedSubscription {
  id: number;
  nonce: string;
}

/** Separates these signatures from anything else the secret might ever sign. */
const context = "phenomena-atlas:unsubscribe:v1";
/** Ids are PostgreSQL integers. */
const maxId = 2_147_483_647;
const tokenPattern = /^([1-9][0-9]{0,9})\.([A-Za-z0-9_-]{43})$/;

/** A new subscription's nonce: 32 random bytes, in base64url. */
export function newSubscriptionNonce(): string {
  return randomBytes(32).toString("base64url");
}

/** The token of the subscription's unsubscribe link. The same every time for the same subscription and secret. */
export function buildUnsubscribeToken(secret: string, subscription: SignedSubscription): string {
  return `${subscription.id}.${signatureOf(secret, subscription)}`;
}

/**
 * The id of the subscription a token names, or undefined when it is not a token at all. The
 * id is not proof of anything: check the token against that subscription with
 * checkUnsubscribeToken before acting on it.
 */
export function subscriptionIdOfToken(token: string): number | undefined {
  const match = tokenPattern.exec(token);
  const id = match ? Number(match[1]) : undefined;
  return id !== undefined && id <= maxId ? id : undefined;
}

/**
 * Whether the token is the one of this subscription, signed with this secret. The signatures
 * are compared in constant time.
 */
export function checkUnsubscribeToken(secret: string, token: string, subscription: SignedSubscription): boolean {
  if (subscriptionIdOfToken(token) !== subscription.id) {
    return false;
  }
  const given = Buffer.from(token.slice(token.indexOf(".") + 1), "ascii");
  const expected = Buffer.from(signatureOf(secret, subscription), "ascii");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function signatureOf(secret: string, { id, nonce }: SignedSubscription): string {
  return createHmac("sha256", secret).update(`${context}:${id}:${nonce}`).digest("base64url");
}
