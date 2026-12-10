import { type ArgumentsHost, BadRequestException, HttpException, Logger } from "@nestjs/common";
import { MethodNotAllowed, NotFound, Unauthorized, UnsupportedMediaType } from "express-openapi-validator/dist/framework/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContractErrorFilter } from "./contract-error.filter.js";
import { ContractHttpException } from "./contract-http.exception.js";

/** Runs the filter on one exception and returns what it answered. */
function answer(exception: unknown, request: { headers: Record<string, string> } = { headers: { "content-type": "application/json" } }) {
  const sent: { status?: number; body?: unknown; headers: Record<string, string> } = { headers: {} };
  const response = {
    setHeader: (name: string, value: string) => {
      sent.headers[name] = value;
    },
    status: (status: number) => {
      sent.status = status;
      return { json: (body: unknown) => (sent.body = body) };
    },
  };
  const host = { switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }) } as unknown as ArgumentsHost;
  new ContractErrorFilter().catch(exception, host);
  return sent;
}

describe("ContractErrorFilter", () => {
  let logged: unknown[];

  beforeEach(() => {
    logged = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((message: unknown) => {
      logged.push(message);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("answers a body over the parser's limit as a file too large", () => {
    expect(answer(Object.assign(new Error("request entity too large"), { type: "entity.too.large" }))).toEqual({
      status: 400,
      body: { code: "file_too_large", message: "The file is too large." },
      headers: {},
    });
  });

  it("answers the validator's refusals with their status, a stable code and the errors it found", () => {
    const sent = answer(new NotFound({ path: "/nowhere", message: "not found" }));
    expect(sent.status).toBe(404);
    expect(sent.body).toMatchObject({ code: "not_found", message: "not found", details: { errors: expect.any(Array) as unknown } });
  });

  it("answers a missing body as a bad request, and a body of another type as unsupported", () => {
    const unsupported = new UnsupportedMediaType({ path: "/categories", message: "unsupported media type undefined" });
    expect(answer(unsupported, { headers: {} })).toEqual({
      status: 400,
      body: { code: "invalid_request", message: "The request needs a body." },
      headers: {},
    });
    expect(answer(unsupported, { headers: { "content-type": "text/plain" } }).status).toBe(415);
  });

  it("names the allowed methods of a 405 and the scheme of a 401", () => {
    expect(answer(new MethodNotAllowed({ path: "/health", headers: { Allow: "GET" } })).headers).toEqual({ Allow: "GET" });
    expect(answer(new Unauthorized({ path: "/accounts/me" })).headers).toEqual({ "WWW-Authenticate": "Bearer" });
  });

  it("keeps the code and details a use case chose, including a deliberate 503", () => {
    expect(answer(new ContractHttpException(409, "revision_conflict", "Stale.", { current: 3 }))).toEqual({
      status: 409,
      body: { code: "revision_conflict", message: "Stale.", details: { current: 3 } },
      headers: {},
    });
    expect(answer(new ContractHttpException(503, "identity_provider_unavailable", "Try later.")).body).toEqual({
      code: "identity_provider_unavailable",
      message: "Try later.",
    });
  });

  it("gives other client errors the code of their status, or a generic one", () => {
    expect(answer(new BadRequestException("Bad.")).body).toEqual({ code: "invalid_request", message: "Bad." });
    expect(answer(new HttpException("Teapot.", 418)).body).toEqual({ code: "request_failed", message: "Teapot." });
  });

  it("answers anything else as an internal error, without its message, and logs it", () => {
    const failure = new Error("connection string with a secret");
    expect(answer(failure)).toEqual({ status: 500, body: { code: "internal_error", message: "An unexpected error occurred." }, headers: {} });
    expect(answer(new ContractHttpException(500, "boom", "Internal detail.")).body).toEqual({
      code: "internal_error",
      message: "An unexpected error occurred.",
    });
    expect(answer("a thrown string").status).toBe(500);
    expect(logged).toEqual([failure.stack, expect.stringContaining("Internal detail."), "a thrown string"]);
  });
});
