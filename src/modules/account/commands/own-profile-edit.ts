import { err, ok, type Result } from "neverthrow";
import type { Account, ProfileEdit } from "../domain/account.entity.js";
import { EmailChangeNeedsConfirmationError } from "../domain/account.errors.js";

/**
 * A person's edit of their own details, without the email. They change it through the
 * identity provider, which keeps the old address until the new one is confirmed (ADR 0028).
 * Sending back the current email, ignoring case, is accepted, as older clients do; any other
 * address is refused, and nothing changes.
 */
export function ownProfileEdit(account: Account, edit: ProfileEdit): Result<ProfileEdit, EmailChangeNeedsConfirmationError> {
  const current = account.toProps().email;
  if (edit.email !== undefined && edit.email.toLowerCase() !== current?.toLowerCase()) {
    return err(new EmailChangeNeedsConfirmationError());
  }
  return ok({ firstName: edit.firstName, lastName: edit.lastName });
}
