import nodemailer, { type Transporter } from "nodemailer";
import type { MailMessage, MailSender } from "./mail-message.js";
import type { MailOptions } from "./mail-options.js";

/**
 * Hands mail to the SMTP server, over one connection per mail, so there is nothing to close.
 * Throws when the server refuses it or cannot be reached.
 */
export class SmtpMailSender implements MailSender {
  private readonly transporter: Transporter;

  constructor(private readonly options: MailOptions) {
    this.transporter = nodemailer.createTransport({
      host: options.host,
      port: options.port,
      secure: options.ssl,
      requireTLS: options.starttls,
      // Without STARTTLS required, nodemailer still upgrades when the server offers it.
      // Mailpit offers it with a certificate nobody trusts, so plain means plain.
      ignoreTLS: !options.ssl && !options.starttls,
      auth: options.user ? { user: options.user, pass: options.password } : undefined,
    });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: { name: this.options.fromName, address: this.options.from },
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }
}
