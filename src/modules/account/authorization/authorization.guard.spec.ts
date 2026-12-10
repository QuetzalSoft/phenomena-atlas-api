import type { ExecutionContext } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { ContractHttpException } from "../../../libs/api/contract-http.exception.js";
import type { AccountRepositoryPort } from "../database/account.repository.port.js";
import type { Account } from "../domain/account.entity.js";
import { type AuthorizedRequest, AuthorizationGuard, callerHas, callerOf, minimumRoleExtension } from "./authorization.guard.js";

const analyst = { id: 7, role: "analyst" } as unknown as Account;

const accounts = { ensureForPrincipal: () => Promise.resolve(analyst) } as unknown as AccountRepositoryPort;

function contextFor(request: Partial<AuthorizedRequest>): ExecutionContext {
  const full = { method: "GET", path: "/somewhere", ...request };
  return { switchToHttp: () => ({ getRequest: () => full }) } as unknown as ExecutionContext;
}

const guard = new AuthorizationGuard(accounts);
const principal = { subject: "s" } as unknown as AuthorizedRequest["principal"];

describe("AuthorizationGuard", () => {
  it("lets anyone through an operation the contract leaves public", async () => {
    // An empty requirement among the alternatives is OpenAPI's way of saying "no token needed".
    await expect(guard.canActivate(contextFor({ openapi: { schema: { security: [{}, { bearer: [] }] } } }))).resolves.toBe(true);
  });

  it("lets a caller whose role meets the minimum through, and refuses one whose role does not", async () => {
    await expect(guard.canActivate(contextFor({ principal, openapi: { schema: { [minimumRoleExtension]: "analyst" } } }))).resolves.toBe(true);
    await expect(
      guard.canActivate(contextFor({ principal, openapi: { schema: { [minimumRoleExtension]: "admin" } } })),
    ).rejects.toBeInstanceOf(ContractHttpException);
  });

  it("refuses a protected operation without an account", async () => {
    await expect(guard.canActivate(contextFor({ openapi: { schema: { [minimumRoleExtension]: "user" } } }))).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  // Wiring bugs: each fails loudly rather than letting the request through.
  it("fails on a route the contract does not declare", async () => {
    await expect(guard.canActivate(contextFor({}))).rejects.toThrow("No contract operation for GET /somewhere.");
  });

  it("fails on a protected operation that states no minimum role", async () => {
    await expect(guard.canActivate(contextFor({ openapi: { schema: {} } }))).rejects.toThrow("states no minimum role");
    await expect(guard.canActivate(contextFor({ openapi: { schema: { security: [{ bearer: [] }] } } }))).rejects.toThrow(
      "states no minimum role",
    );
  });

  it("fails on a minimum role it does not know", async () => {
    await expect(guard.canActivate(contextFor({ openapi: { schema: { [minimumRoleExtension]: "owner" } } }))).rejects.toThrow(
      'unknown minimum role "owner"',
    );
  });
});

describe("callerOf", () => {
  it("gives the caller's account, and fails where the guard set none", () => {
    expect(callerOf({ account: analyst } as AuthorizedRequest)).toBe(analyst);
    expect(() => callerOf({} as AuthorizedRequest)).toThrow("the request has none");
  });
});

describe("callerHas", () => {
  it("tells whether the caller holds a role, and an anonymous caller holds none", () => {
    expect(callerHas({ account: analyst } as AuthorizedRequest, "user")).toBe(true);
    expect(callerHas({ account: analyst } as AuthorizedRequest, "admin")).toBe(false);
    expect(callerHas({} as AuthorizedRequest, "user")).toBe(false);
  });
});
