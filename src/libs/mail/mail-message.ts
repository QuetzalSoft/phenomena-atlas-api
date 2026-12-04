/** One mail, as a module asks for it to be sent. It is stored as a job, so it is plain data. */
export interface MailMessage {
  to: string;
  subject: string;
  /** The body for clients that show plain text, and the one every mail carries. */
  text: string;
  html: string;
}

/** Sends a mail now. The SMTP adapter in production and in tests. */
export interface MailSender {
  send(message: MailMessage): Promise<void>;
}

/** Injection token for the `MailSender`. */
export const MAIL_SENDER = Symbol("MAIL_SENDER");
