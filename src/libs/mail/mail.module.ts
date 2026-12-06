import { type DynamicModule, Module } from "@nestjs/common";
import { MAIL_SENDER } from "./mail-message.js";
import type { MailOptions } from "./mail-options.js";
import { Mailbox } from "./mailbox.js";
import { SmtpMailSender } from "./smtp-mail-sender.js";

/**
 * Provides the `Mailbox` to every module, and sends what is posted to it over SMTP. The
 * `MAIL_SENDER` is exported too, for mail that must be recorded only once the server accepts it.
 */
@Module({})
export class MailModule {
  static forRoot(options: MailOptions): DynamicModule {
    return {
      module: MailModule,
      global: true,
      providers: [{ provide: MAIL_SENDER, useValue: new SmtpMailSender(options) }, Mailbox],
      exports: [MAIL_SENDER, Mailbox],
    };
  }
}
