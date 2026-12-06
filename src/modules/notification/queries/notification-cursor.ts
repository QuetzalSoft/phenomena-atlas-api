import { err, ok, type Result } from "neverthrow";

/**
 * Where a page of notifications ends: the last one's sending time and id. The time is kept as
 * PostgreSQL renders it, to the microsecond, like the incident reports' cursor: a JavaScript Date
 * stops at milliseconds, and a cursor rounded to them would skip or repeat notifications.
 */
export interface NotificationCursor {
  sentAt: string;
  id: number;
}

export class InvalidCursorError extends Error {
  readonly code = "invalid_cursor";

  constructor() {
    super("The cursor is not one this API returned.");
  }
}

const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Opaque to clients, so its format can change without changing the contract. */
export function encodeCursor(cursor: NotificationCursor): string {
  return Buffer.from(JSON.stringify([cursor.sentAt, cursor.id])).toString("base64url");
}

export function decodeCursor(value: string): Result<NotificationCursor, InvalidCursorError> {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (Array.isArray(decoded) && decoded.length === 2) {
      const [sentAt, id] = decoded as unknown[];
      if (typeof sentAt === "string" && timestamp.test(sentAt) && Number.isSafeInteger(id) && (id as number) > 0) {
        return ok({ sentAt, id: id as number });
      }
    }
  } catch {
    // Not base64url JSON: falls through to the error below.
  }
  return err(new InvalidCursorError());
}
