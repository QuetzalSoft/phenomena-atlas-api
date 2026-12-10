import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from "@nestjs/common";
import type { Request, Response } from "express";
// The package does not export its base error class from the root.
import { HttpError as ValidatorHttpError } from "express-openapi-validator/dist/framework/types.js";
import type { Schemas } from "./contract.js";
import { ContractHttpException } from "./contract-http.exception.js";

// Stable codes for failures that are not specific to a use case. Codes are part of the
// public product, so they are listed here rather than derived from framework messages.
const codeByStatus: Record<number, string> = {
  400: "invalid_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  406: "not_acceptable",
  413: "payload_too_large",
  415: "unsupported_media_type",
};

/** Renders every failure, including validator failures, as the contract's Error shape. */
@Catch()
export class ContractErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ContractErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();

    // The body parser refuses a body over its limit. Only a CSV file has a limit this low.
    if (isTooLargeBody(exception)) {
      this.send(response, 400, "The file is too large.", undefined, "file_too_large");
      return;
    }

    // A request with no body at all, where the operation needs one, is a bad request: its
    // media type is not unsupported, it is missing. Every operation with a body documents a 400.
    const request = host.switchToHttp().getRequest<Request | undefined>();
    if (exception instanceof ValidatorHttpError && exception.status === 415 && request && !request.headers["content-type"]) {
      this.send(response, 400, "The request needs a body.");
      return;
    }

    if (exception instanceof ValidatorHttpError && exception.status < 500) {
      // A 405 needs its Allow header, and conformance checks fail without it.
      if (exception.headers?.Allow) {
        response.setHeader("Allow", exception.headers.Allow);
      }
      // RFC 6750: a 401 names the scheme the client must use.
      if (exception.status === 401) {
        response.setHeader("WWW-Authenticate", "Bearer");
      }
      this.send(response, exception.status, exception.message, { errors: exception.errors });
      return;
    }

    // A 503 is deliberate: the use case names it and its contract code. Any other 5xx is a bug.
    if (exception instanceof ContractHttpException && (exception.getStatus() < 500 || exception.getStatus() === 503)) {
      this.send(response, exception.getStatus(), exception.message, exception.details, exception.code);
      return;
    }

    if (exception instanceof HttpException && exception.getStatus() < 500) {
      this.send(response, exception.getStatus(), exception.message);
      return;
    }

    this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : exception);
    this.send(response, 500, "An unexpected error occurred.");
  }

  private send(
    response: Response,
    status: number,
    message: string,
    details?: Record<string, unknown>,
    code?: string,
  ): void {
    const body: Schemas["Error"] = {
      code: code ?? (status >= 500 ? "internal_error" : (codeByStatus[status] ?? "request_failed")),
      message,
      ...(details && { details }),
    };
    response.status(status).json(body);
  }
}

function isTooLargeBody(exception: unknown): boolean {
  return typeof exception === "object" && exception !== null && "type" in exception && exception.type === "entity.too.large";
}
