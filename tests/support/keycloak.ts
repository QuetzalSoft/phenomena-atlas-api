import { inject } from "vitest";
import type { AccessTokenOptions } from "../../src/libs/auth/access-token-verifier.js";
import type { KeycloakAdminOptions } from "../../src/libs/identity/keycloak-admin-options.js";

export const realm = "phenomena-atlas";

/** The web client, plus the ability to log in with a password, which only tests need. */
export const testClientId = "phenomena-atlas-web-tests";
/** Like the test client, but its tokens are not meant for the API. */
export const otherAudienceClientId = "other-audience-tests";

/** The settings the API uses to accept tokens from the test Keycloak. */
export function testAuthOptions(): AccessTokenOptions {
  const issuer = `${inject("keycloakUrl")}/realms/${realm}`;
  return {
    issuer,
    audience: "phenomena-atlas-api",
    jwksUrl: `${issuer}/protocol/openid-connect/certs`,
  };
}

/** The settings the API uses to edit accounts in the test Keycloak, as the development realm defines them. */
export function testKeycloakAdminOptions(): KeycloakAdminOptions {
  const { issuer } = testAuthOptions();
  return {
    tokenUrl: `${issuer}/protocol/openid-connect/token`,
    adminUrl: `${inject("keycloakUrl")}/admin/realms/${realm}`,
    clientId: "phenomena-atlas-account-admin",
    clientSecret: "dev-only-account-admin-secret",
  };
}

/** The same settings as environment variables, for `loadAppConfig`. */
export function testAuthEnv(): Record<string, string> {
  const { issuer, audience, jwksUrl } = testAuthOptions();
  const admin = testKeycloakAdminOptions();
  return {
    AUTH_ISSUER: issuer,
    AUTH_AUDIENCE: audience,
    AUTH_JWKS_URL: jwksUrl,
    KEYCLOAK_TOKEN_URL: admin.tokenUrl,
    KEYCLOAK_ADMIN_URL: admin.adminUrl,
    KEYCLOAK_ADMIN_CLIENT_ID: admin.clientId,
    KEYCLOAK_ADMIN_CLIENT_SECRET: admin.clientSecret,
  };
}

/**
 * People who exist only in the test Keycloak, so each spec can sign in as someone no other
 * spec touches. Their password is their username.
 */
export const testUsernames = ["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi", "ivan", "judy", "karl", "lena", "mike", "nina", "oscar", "olga", "quinn", "pete", "rita", "sam", "tina", "uma", "vera"] as const;
export type TestUsername = (typeof testUsernames)[number];

/** The profile Keycloak holds for a test user, and so the one their tokens carry. */
export function testUserProfile(username: TestUsername) {
  const firstName = username[0]?.toUpperCase() + username.slice(1);
  return { username, email: `${username}@tests.phenomena-atlas.local`, firstName, lastName: "Tester" };
}

export interface IssueOptions {
  clientId?: string;
  /** The realm's `dev` user by default. */
  username?: "dev" | TestUsername;
}

/** Logs in and returns the access token Keycloak issues. */
export async function issueAccessToken({ clientId = testClientId, username = "dev" }: IssueOptions = {}): Promise<string> {
  const response = await fetch(`${testAuthOptions().issuer}/protocol/openid-connect/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "password", client_id: clientId, username, password: username }),
  });
  if (!response.ok) {
    throw new Error(`Keycloak refused the login: ${response.status} ${await response.text()}`);
  }
  const { access_token } = (await response.json()) as { access_token: string };
  return access_token;
}

/** A token for the service account the API edits accounts with, which tests use to set Keycloak up. */
export async function issueAdminToken(): Promise<string> {
  const { tokenUrl, clientId, clientSecret } = testKeycloakAdminOptions();
  const response = await fetch(tokenUrl, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }),
  });
  if (!response.ok) {
    throw new Error(`Keycloak refused the service account: ${response.status} ${await response.text()}`);
  }
  const { access_token } = (await response.json()) as { access_token: string };
  return access_token;
}

/**
 * Marks the person's email as verified, as following the link in Keycloak's verification mail
 * does. The realm has `verifyEmail` on, so someone whose email changed cannot sign in until then.
 * The web E2E follows the real link.
 */
export async function confirmEmail(username: TestUsername): Promise<void> {
  const headers = { authorization: `Bearer ${await issueAdminToken()}`, "content-type": "application/json" };
  const { adminUrl } = testKeycloakAdminOptions();
  const found = await fetch(`${adminUrl}/users?exact=true&username=${encodeURIComponent(username)}`, { headers });
  const [user] = (await found.json()) as Record<string, unknown>[];
  if (!user) {
    throw new Error(`Keycloak has no user ${username}.`);
  }
  // Keycloak's update replaces the user, so the whole representation goes back.
  const saved = await fetch(`${adminUrl}/users/${String(user.id)}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ ...user, emailVerified: true }),
  });
  if (!saved.ok) {
    throw new Error(`Keycloak refused to verify ${username}'s email: ${saved.status} ${await saved.text()}`);
  }
}
