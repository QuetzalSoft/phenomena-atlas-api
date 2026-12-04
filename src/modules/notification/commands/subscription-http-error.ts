import { ContractHttpException } from "../../../libs/api/contract-http.exception.js";
import { PhenomenonNotFoundError } from "../../phenomenon/phenomenon.public.js";
import {
  EmailNotVerifiedError,
  type PhenomenonNotAcceptingSubscriptionsError,
  SubscriptionNotFoundError,
  SubscriptionRegionNotFoundError,
} from "../domain/subscription.errors.js";

export type SubscriptionCommandError =
  | EmailNotVerifiedError
  | PhenomenonNotFoundError
  | PhenomenonNotAcceptingSubscriptionsError
  | SubscriptionRegionNotFoundError
  | SubscriptionNotFoundError;

/** The contract's answer to a refused subscription command. */
export function subscriptionHttpError(error: SubscriptionCommandError): ContractHttpException {
  if (error instanceof SubscriptionRegionNotFoundError) {
    return new ContractHttpException(400, error.code, error.message, { ...error.details });
  }
  if (error instanceof EmailNotVerifiedError) {
    return new ContractHttpException(403, error.code, error.message);
  }
  if (error instanceof PhenomenonNotFoundError || error instanceof SubscriptionNotFoundError) {
    return new ContractHttpException(404, error.code, error.message);
  }
  return new ContractHttpException(409, error.code, error.message);
}
