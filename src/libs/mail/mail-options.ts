/**
 * How the API reaches its SMTP server: Mailpit locally and in tests, Resend in deployments
 * (ADR 0019 in the system repository). Keycloak takes the same SMTP_* variables.
 */
export interface MailOptions {
  host: string;
  port: number;
  /** TLS from the first byte, as on port 465. */
  ssl: boolean;
  /** Upgrade the connection with STARTTLS, and refuse a server that cannot, as on port 587. */
  starttls: boolean;
  /** Both or neither: without them the server is used without authentication. */
  user?: string;
  /** Comes from deployment configuration, never from the repository. */
  password?: string;
  /** The sender's address, on a domain the mail server is allowed to send for. */
  from: string;
  /** The sender's name, as mail clients show it. */
  fromName: string;
}
