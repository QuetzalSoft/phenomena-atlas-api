import type { AccessTokenOptions } from "../libs/auth/access-token-verifier.js";
import type { KeycloakAdminOptions } from "../libs/identity/keycloak-admin-options.js";
import type { MailOptions } from "../libs/mail/mail-options.js";

export interface AppConfig {
  port: number;
  /** Origins allowed by CORS: the web client, and any other browser client. */
  webOrigins: string[];
  /** Validate responses against the contract. On in tests, off in production. */
  validateResponses: boolean;
  /** PostgreSQL connection URL. Required, so a missing setting never points at the wrong database. */
  databaseUrl: string;
  /**
   * Whether this process works background jobs, such as recomputing phenomenon indexes, and
   * sends scheduled ones. On unless JOB_WORKERS is "false". Off, it still queues them.
   */
  jobWorkers: boolean;
  /** Which access tokens to accept. Required, so a missing setting never weakens the check. */
  auth: AccessTokenOptions;
  /** The service account that edits account details in Keycloak. Required, like the checks above. */
  keycloakAdmin: KeycloakAdminOptions;
  /** The SMTP server mail goes through. Required, so a missing setting never loses mail silently. */
  mail: MailOptions;
  /**
   * The key the unsubscribe links of notification mails are signed with (ADR 0029). Required,
   * so a missing setting never leaves those links unsigned. Changing it makes every link
   * already sent useless.
   */
  unsubscribeTokenSecret: string;
  /** Mailing subscribers when an index worsens (ADR 0029). Every setting optional. */
  notifications: NotificationOptions;
}

export interface NotificationOptions {
  /** Whether index worsenings are checked and mailed. On unless NOTIFICATIONS_ENABLED is "false". */
  enabled: boolean;
  /** How many notification mails a day, in the metropolitan area, at most. 300 unless set. */
  dailyMailLimit: number;
  /** Where the web is, for the links in the mail. The first web origin unless WEB_BASE_URL is set. */
  webBaseUrl: string;
}

/**
 * 300 notification mails a day: Gmail sends about 500 a day for the whole account (ADR 0027),
 * which leaves about 200 for account mail.
 */
export const defaultDailyNotificationMailLimit = 300;

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const webOrigins = (env.WEB_ORIGIN ?? "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  return {
    port: Number(env.PORT ?? 8000),
    webOrigins,
    validateResponses: env.VALIDATE_RESPONSES === "true",
    databaseUrl: loadDatabaseUrl(env),
    jobWorkers: env.JOB_WORKERS !== "false",
    auth: {
      issuer: required(env, "AUTH_ISSUER"),
      audience: required(env, "AUTH_AUDIENCE"),
      jwksUrl: required(env, "AUTH_JWKS_URL"),
    },
    keycloakAdmin: {
      tokenUrl: required(env, "KEYCLOAK_TOKEN_URL"),
      adminUrl: required(env, "KEYCLOAK_ADMIN_URL"),
      clientId: required(env, "KEYCLOAK_ADMIN_CLIENT_ID"),
      clientSecret: required(env, "KEYCLOAK_ADMIN_CLIENT_SECRET"),
    },
    mail: loadMailOptions(env),
    unsubscribeTokenSecret: required(env, "UNSUBSCRIBE_TOKEN_SECRET"),
    notifications: loadNotificationOptions(env, webOrigins),
  };
}

function loadNotificationOptions(env: NodeJS.ProcessEnv, webOrigins: string[]): NotificationOptions {
  const limit = env.NOTIFICATIONS_DAILY_MAIL_LIMIT ? Number(env.NOTIFICATIONS_DAILY_MAIL_LIMIT) : defaultDailyNotificationMailLimit;
  if (!Number.isInteger(limit) || limit < 0) {
    throw new Error("NOTIFICATIONS_DAILY_MAIL_LIMIT is not a whole number of mails.");
  }
  const webBaseUrl = (env.WEB_BASE_URL || webOrigins[0] || "http://localhost:3000").replace(/\/+$/, "");
  if (!URL.canParse(webBaseUrl)) {
    throw new Error("WEB_BASE_URL is not a URL.");
  }
  return { enabled: env.NOTIFICATIONS_ENABLED !== "false", dailyMailLimit: limit, webBaseUrl };
}

/** The same SMTP_* variables Keycloak's realm reads, so one set configures both. */
function loadMailOptions(env: NodeJS.ProcessEnv): MailOptions {
  const port = Number(required(env, "SMTP_PORT"));
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("SMTP_PORT is not a port number.");
  }
  const user = env.SMTP_USER || undefined;
  const password = env.SMTP_PASSWORD || undefined;
  if (Boolean(user) !== Boolean(password)) {
    throw new Error("SMTP_USER and SMTP_PASSWORD are set together or not at all.");
  }
  return {
    host: required(env, "SMTP_HOST"),
    port,
    ssl: env.SMTP_SSL === "true",
    starttls: env.SMTP_STARTTLS === "true",
    user,
    password,
    from: required(env, "SMTP_FROM"),
    fromName: env.SMTP_FROM_NAME || "Phenomena Atlas",
  };
}

/** The only setting the migrations need, so running them does not require the rest. */
export function loadDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return required(env, "DATABASE_URL");
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) {
    throw new Error(`${name} is not set.`);
  }
  return value;
}
