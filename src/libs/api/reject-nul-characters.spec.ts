import type { Request, Response } from "express";
import { describe, expect, it } from "vitest";
import { ContractHttpException } from "./contract-http.exception.js";
import { rejectNulCharacters } from "./reject-nul-characters.js";

function verdict(body: unknown, query: Record<string, unknown> = {}): unknown {
  let passed: unknown = "not called";
  rejectNulCharacters({ body, query } as unknown as Request, {} as Response, (error?: unknown) => {
    passed = error;
  });
  return passed;
}

describe("rejectNulCharacters", () => {
  it("lets text without the NUL character through, whatever its shape", () => {
    expect(verdict({ name: "Água", tags: ["a", { b: "ñ" }], count: 3, flag: null })).toBeUndefined();
    expect(verdict("regionId,occurredOn\r\n1,2026-11-01")).toBeUndefined();
    expect(verdict(undefined, { q: "ana" })).toBeUndefined();
  });

  it("refuses it anywhere in the body, a CSV file, a key or the query", () => {
    for (const [body, query] of [
      [{ description: "a\u0000b" }, {}],
      [{ characteristics: [{ options: [{ label: "\u0000" }] }] }, {}],
      ["1,2026-11-01,\u0000", {}],
      [{ ["k\u0000"]: 1 }, {}],
      [undefined, { q: ["a", "\u0000"] }],
    ] as const) {
      const error = verdict(body, query);
      expect(error).toBeInstanceOf(ContractHttpException);
      expect(error).toMatchObject({ code: "invalid_request" });
    }
  });
});
