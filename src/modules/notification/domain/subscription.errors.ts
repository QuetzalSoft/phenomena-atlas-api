export class EmailNotVerifiedError extends Error {
  readonly code = "email_not_verified";

  constructor() {
    super("Only an account whose email the identity provider has verified can follow a phenomenon.");
  }
}

export class PhenomenonNotAcceptingSubscriptionsError extends Error {
  readonly code = "phenomenon_not_accepting_subscriptions";

  constructor() {
    super("Only a published phenomenon can be followed.");
  }
}

/** A chosen region is not part of the current partition. `path` points at it in the request body. */
export class SubscriptionRegionNotFoundError extends Error {
  readonly code = "region_not_found";

  constructor(readonly details: { path: string }) {
    super("The region is not part of the current partition.");
  }
}

export class SubscriptionNotFoundError extends Error {
  readonly code = "subscription_not_found";

  constructor() {
    super("There is no such subscription.");
  }
}
