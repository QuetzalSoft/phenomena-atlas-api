import type { MailMessage } from "../../../../libs/mail/mail-message.js";
import type { AccountProps } from "../../domain/account.entity.js";

type Details = Pick<AccountProps, "firstName" | "lastName" | "email">;

/**
 * The mail that tells a person an admin changed their details. It goes to their address, and
 * when that is what changed, to the previous one too, so someone whose address was taken over
 * learns of it. None when nothing changed.
 */
export function accountDetailsChangedMails(before: Details, after: Details): MailMessage[] {
  const changes = [
    change("First name", before.firstName, after.firstName),
    change("Last name", before.lastName, after.lastName),
    change("Email", before.email, after.email),
  ].filter((line) => line !== undefined);
  if (changes.length === 0) {
    return [];
  }
  const recipients = [after.email, before.email !== after.email ? before.email : undefined].filter(
    (address): address is string => Boolean(address),
  );

  const subject = "An administrator changed your account details";
  const intro = "An administrator of Phenomena Atlas changed the details of your account:";
  const outro = "If you did not expect this change, contact an administrator of Phenomena Atlas.";
  const text = [intro, "", ...changes.map(({ label, from, to }) => `- ${label}: ${from} -> ${to}`), "", outro].join("\n");
  const html = [
    // Inline styles, since many mail clients drop style sheets.
    `<div style="font-family: system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; line-height: 1.5; color: #1f2933;">`,
    `<p>${intro}</p>`,
    "<ul>",
    ...changes.map(({ label, from, to }) => `<li>${label}: ${escape(from)} &rarr; ${escape(to)}</li>`),
    "</ul>",
    `<p>${outro}</p>`,
    "</div>",
  ].join("\n");

  return recipients.map((to) => ({ to, subject, text, html }));
}

function change(label: string, from: string | undefined, to: string | undefined) {
  return from === to ? undefined : { label, from: from ?? "(none)", to: to ?? "(none)" };
}

function escape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
