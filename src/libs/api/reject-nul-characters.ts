import type { NextFunction, Request, Response } from "express";
import { ContractHttpException } from "./contract-http.exception.js";

/**
 * Refuses a request with the NUL character in its body or query. PostgreSQL cannot store it in
 * text or JSON, so it would fail there with a 500; no field of the contract needs it.
 */
export function rejectNulCharacters(request: Request, _response: Response, next: NextFunction): void {
  if (holdsNul(request.body) || holdsNul(request.query)) {
    next(new ContractHttpException(400, "invalid_request", "Text cannot contain the NUL character (U+0000)."));
    return;
  }
  next();
}

function holdsNul(value: unknown): boolean {
  if (typeof value === "string") {
    return value.includes("\u0000");
  }
  if (Array.isArray(value)) {
    return value.some(holdsNul);
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).some(([key, item]) => key.includes("\u0000") || holdsNul(item));
  }
  return false;
}
