import type { SubscriptionRegions } from "../domain/subscription.js";
import type { SignedSubscription } from "../domain/unsubscribe-token.js";

export interface SubscriptionRepositoryPort {
  /**
   * Creates the account's subscription to the phenomenon, or replaces its regions. `nonce` is
   * only used when it is created: replacing keeps the one it has, and with it the link of its mails.
   */
  put(subscription: { accountId: string; phenomenonId: number; regions: SubscriptionRegions; nonce: string }): Promise<void>;

  /** Deletes the account's subscription to the phenomenon. False when there was none. */
  deleteMine(accountId: string, phenomenonId: number): Promise<boolean>;

  /** The id and nonce of the subscription with that id, or undefined. */
  findSigned(id: number): Promise<SignedSubscription | undefined>;

  /** Deletes the subscription if it still has that nonce. False when it does not exist any more. */
  deleteSigned(subscription: SignedSubscription): Promise<boolean>;

  transaction<T>(work: () => Promise<T>): Promise<T>;
}
