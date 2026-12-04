import type { Result } from "neverthrow";
import type { Locale } from "../../../libs/locale/locale.js";
import type {
  AccountUpdateUnavailableError,
  EmailAlreadyInUseError,
  InvalidAccountDetailsError,
} from "./account.errors.js";
import type { ProfileEdit } from "./account.entity.js";

export type UpdateProfileError = EmailAlreadyInUseError | InvalidAccountDetailsError | AccountUpdateUnavailableError;

/** The identity provider, which is the source of truth for the details of an account. */
export interface IdentityProviderPort {
  /**
   * Writes the person's first name, last name and, when `edit` has one, email. It either
   * changes all of them or none, and reports why it did not. `subject` is the identity
   * provider's id for the person. A changed email counts as verified: only an admin changes
   * someone's email this way, and an admin's change is trusted. Answers the details as the
   * identity provider keeps them, which may differ from `edit`, such as an email in lower case.
   */
  updateProfile(subject: string, edit: ProfileEdit): Promise<Result<ProfileEdit, UpdateProfileError>>;
  /**
   * Writes the person's language, which the identity provider uses for its own pages and mail.
   * It changes it or reports that it could not.
   */
  updateLocale(subject: string, locale: Locale): Promise<Result<void, AccountUpdateUnavailableError>>;
}
