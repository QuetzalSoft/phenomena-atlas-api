import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountUpdateUnavailableError, EmailAlreadyInUseError, InvalidAccountDetailsError } from "../domain/account.errors.js";
import { KeycloakIdentityProvider } from "./keycloak-identity-provider.js";

const options = {
  tokenUrl: "https://keycloak.test/realms/atlas/protocol/openid-connect/token",
  adminUrl: "https://keycloak.test/admin/realms/atlas",
  clientId: "phenomena-atlas-api",
  clientSecret: "secret",
};
const userUrl = `${options.adminUrl}/users/a%2Fb`;

/** One answer of the fake Keycloak, by method and URL, in the order they are asked for. */
type Answer = { status: number; body?: unknown } | Error;

/**
 * Stands in for Keycloak: each call takes the next answer queued for its method and URL.
 * The token endpoint answers with a token that lasts an hour unless told otherwise.
 */
function fakeKeycloak() {
  const queued = new Map<string, Answer[]>();
  const calls: { method: string; url: string; body?: unknown; authorization?: string }[] = [];
  let tokens = 0;
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({
      method,
      url,
      body: typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
      authorization: headers.authorization,
    });
    const answer =
      queued.get(`${method} ${url}`)?.shift() ??
      (url === options.tokenUrl ? { status: 200, body: { access_token: `token-${++tokens}`, expires_in: 3600 } } : { status: 500 });
    if (answer instanceof Error) {
      return Promise.reject(answer);
    }
    return Promise.resolve(new Response(answer.body === undefined ? null : JSON.stringify(answer.body), { status: answer.status }));
  });
  return {
    calls,
    answer(method: string, url: string, ...answers: Answer[]) {
      queued.set(`${method} ${url}`, [...(queued.get(`${method} ${url}`) ?? []), ...answers]);
    },
  };
}

const user = { id: "a/b", username: "ana", firstName: "Ana", lastName: "Old", email: "ana@example.org", enabled: true, attributes: { team: ["x"] } };

describe("KeycloakIdentityProvider", () => {
  let keycloak: ReturnType<typeof fakeKeycloak>;
  let provider: KeycloakIdentityProvider;
  let errors: string[];

  beforeEach(() => {
    keycloak = fakeKeycloak();
    provider = new KeycloakIdentityProvider(options);
    errors = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      errors.push(String(message));
    });
    vi.spyOn(Logger.prototype, "warn").mockImplementation((message: unknown) => {
      errors.push(String(message));
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("updateProfile", () => {
    it("changes only the names and email of the whole user, and gives back what Keycloak saved", async () => {
      keycloak.answer("GET", userUrl, { status: 200, body: user }, { status: 200, body: { ...user, lastName: "New", email: "ana@new.org" } });
      keycloak.answer("PUT", userUrl, { status: 204 });

      const result = await provider.updateProfile("a/b", { firstName: "Ana", lastName: "New", email: "Ana@New.org" });

      expect(result._unsafeUnwrap()).toEqual({ firstName: "Ana", lastName: "New", email: "ana@new.org" });
      const put = keycloak.calls.find((call) => call.method === "PUT");
      // An admin's change of email is trusted (ADR 0028).
      expect(put?.body).toEqual({ ...user, lastName: "New", email: "Ana@New.org", emailVerified: true });
      expect(put?.authorization).toBe("Bearer token-1");
    });

    it("does not mark the email verified when it only changes case or is not given", async () => {
      keycloak.answer("GET", userUrl, { status: 200, body: user }, { status: 200, body: user }, { status: 200, body: user }, { status: 200, body: user });
      keycloak.answer("PUT", userUrl, { status: 204 }, { status: 204 });

      await provider.updateProfile("a/b", { firstName: "Ana", lastName: "Old", email: "ANA@example.org" });
      await provider.updateProfile("a/b", { firstName: "Ana", lastName: "Old" });

      const puts = keycloak.calls.filter((call) => call.method === "PUT").map((call) => call.body as Record<string, unknown>);
      expect(puts.map((body) => body.emailVerified)).toEqual([undefined, undefined]);
      expect(puts[1]?.email).toBe(user.email);
    });

    it("tells an email in use and details Keycloak refuses apart from an outage", async () => {
      keycloak.answer("GET", userUrl, { status: 200, body: user }, { status: 200, body: user }, { status: 200, body: user });
      keycloak.answer("PUT", userUrl, { status: 409 }, { status: 400 }, { status: 502 });
      const edit = { firstName: "Ana", lastName: "Old", email: "taken@example.org" };

      expect((await provider.updateProfile("a/b", edit))._unsafeUnwrapErr()).toBeInstanceOf(EmailAlreadyInUseError);
      expect((await provider.updateProfile("a/b", edit))._unsafeUnwrapErr()).toBeInstanceOf(InvalidAccountDetailsError);
      expect((await provider.updateProfile("a/b", edit))._unsafeUnwrapErr()).toBeInstanceOf(AccountUpdateUnavailableError);
      expect(errors).toEqual(["Could not update an account in Keycloak: updating the user answered 502."]);
    });

    it("is unavailable when the user cannot be read, and changes nothing", async () => {
      keycloak.answer("GET", userUrl, { status: 404 });

      expect((await provider.updateProfile("a/b", { firstName: "A", lastName: "B" }))._unsafeUnwrapErr()).toBeInstanceOf(
        AccountUpdateUnavailableError,
      );
      expect(keycloak.calls.some((call) => call.method === "PUT")).toBe(false);
      expect(errors).toEqual(["Could not update an account in Keycloak: reading the user answered 404."]);
    });

    it("keeps the edit as sent when it was saved but cannot be read back", async () => {
      keycloak.answer("GET", userUrl, { status: 200, body: user }, { status: 503 });
      keycloak.answer("PUT", userUrl, { status: 204 });
      const edit = { firstName: "Ana", lastName: "New" };

      expect((await provider.updateProfile("a/b", edit))._unsafeUnwrap()).toEqual(edit);
      expect(errors).toEqual(["Updated an account in Keycloak but could not read it back: reading the user back answered 503"]);
    });

    it("is unavailable when Keycloak cannot be reached, and logs no more than the reason", async () => {
      keycloak.answer("GET", userUrl, new TypeError("fetch failed"));

      expect((await provider.updateProfile("a/b", { firstName: "A", lastName: "B" }))._unsafeUnwrapErr()).toBeInstanceOf(
        AccountUpdateUnavailableError,
      );
      expect(errors).toEqual(["Could not update an account in Keycloak: fetch failed"]);
    });

    it("is unavailable when the service account is refused", async () => {
      keycloak.answer("POST", options.tokenUrl, { status: 401 });

      expect((await provider.updateProfile("a/b", { firstName: "A", lastName: "B" }))._unsafeUnwrapErr()).toBeInstanceOf(
        AccountUpdateUnavailableError,
      );
      expect(errors).toEqual(["Could not update an account in Keycloak: Keycloak refused the service account: 401"]);
    });
  });

  describe("the service account's token", () => {
    const tokenRequests = () => keycloak.calls.filter((call) => call.url === options.tokenUrl).length;

    it("is reused until shortly before it expires", async () => {
      keycloak.answer("POST", options.tokenUrl, { status: 200, body: { access_token: "short", expires_in: 20 } });
      keycloak.answer("GET", userUrl, { status: 200, body: user }, { status: 200, body: user }, { status: 200, body: user });
      keycloak.answer("PUT", userUrl, { status: 204 }, { status: 204 }, { status: 204 });

      // Twenty seconds is inside the renewal margin, so the next request takes a new token.
      await provider.updateLocale("a/b", "en");
      await provider.updateLocale("a/b", "es");
      await provider.updateLocale("a/b", "en");

      expect(tokenRequests()).toBe(2);
      expect(keycloak.calls.filter((call) => call.method === "PUT").map((call) => call.authorization)).toEqual([
        "Bearer short",
        "Bearer token-1",
        "Bearer token-1",
      ]);
    });

    it("is dropped when Keycloak answers 401 or 403, so the next request starts over", async () => {
      keycloak.answer("GET", userUrl, { status: 403 }, { status: 200, body: user }, { status: 401 }, { status: 200, body: user });
      keycloak.answer("PUT", userUrl, { status: 204 });

      await provider.updateLocale("a/b", "en");
      await provider.updateLocale("a/b", "en");
      expect(tokenRequests()).toBe(2);

      await provider.updateLocale("a/b", "en");
      await provider.updateLocale("a/b", "en");
      expect(tokenRequests()).toBe(3);
    });

    it("is kept when Keycloak fails for any other reason", async () => {
      keycloak.answer("GET", userUrl, { status: 500 }, { status: 200, body: user });
      keycloak.answer("PUT", userUrl, { status: 204 });

      await provider.updateLocale("a/b", "en");
      await provider.updateLocale("a/b", "en");
      expect(tokenRequests()).toBe(1);
    });
  });

  describe("updateLocale", () => {
    it("sets the locale attribute and keeps the user's other attributes", async () => {
      keycloak.answer("GET", userUrl, { status: 200, body: user });
      keycloak.answer("PUT", userUrl, { status: 204 });

      expect((await provider.updateLocale("a/b", "en")).isOk()).toBe(true);
      expect(keycloak.calls.find((call) => call.method === "PUT")?.body).toEqual({ ...user, attributes: { team: ["x"], locale: ["en"] } });
    });

    it("sets it on a user without attributes", async () => {
      const bare: Record<string, unknown> = { ...user };
      delete bare.attributes;
      keycloak.answer("GET", userUrl, { status: 200, body: bare });
      keycloak.answer("PUT", userUrl, { status: 204 });

      await provider.updateLocale("a/b", "es");
      expect(keycloak.calls.find((call) => call.method === "PUT")?.body).toEqual({ ...bare, attributes: { locale: ["es"] } });
    });

    it("is unavailable when the user cannot be read or written, or Keycloak cannot be reached", async () => {
      keycloak.answer("GET", userUrl, { status: 404 }, { status: 200, body: user }, new TypeError("fetch failed"));
      keycloak.answer("PUT", userUrl, { status: 500 });

      for (let attempt = 0; attempt < 3; attempt++) {
        expect((await provider.updateLocale("a/b", "en"))._unsafeUnwrapErr()).toBeInstanceOf(AccountUpdateUnavailableError);
      }
      expect(errors).toEqual([
        "Could not update an account in Keycloak: reading the user answered 404.",
        "Could not update an account in Keycloak: updating the language answered 500.",
        "Could not update an account's language in Keycloak: fetch failed",
      ]);
    });
  });
});
