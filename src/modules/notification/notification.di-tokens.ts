export const SUBSCRIPTION_REPOSITORY = Symbol("SUBSCRIPTION_REPOSITORY");
/** The key unsubscribe tokens are signed with, from the configuration. A string. */
export const UNSUBSCRIBE_TOKEN_SECRET = Symbol("UNSUBSCRIBE_TOKEN_SECRET");
/** The `NotificationJobOptions`, from the configuration. */
export const NOTIFICATION_OPTIONS = Symbol("NOTIFICATION_OPTIONS");

/** How the index-worsening jobs run (ADR 0029). */
export interface NotificationJobOptions {
  /** Off, both jobs complete without doing anything. */
  enabled: boolean;
  /** Notification mails a day, in the metropolitan area, at most. */
  dailyMailLimit: number;
  /** The web's address without a trailing slash, for the links in the mail. */
  webBaseUrl: string;
}
