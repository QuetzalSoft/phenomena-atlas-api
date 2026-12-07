import type { Locale } from "../../../libs/locale/locale.js";
import type { MailMessage } from "../../../libs/mail/mail-message.js";

/** At most this many regions in one mail, the worst first (ADR 0029). */
export const regionsPerMail = 10;

/** One region the mail lists. */
export interface MailedRegion {
  name: string;
  previousValue: number;
  newValue: number;
}

export interface IndexWorsenedMail {
  to: string;
  locale: Locale;
  phenomenonName: string;
  /** When the computation that worsened started. */
  computedAt: Date;
  /** Already the worst first and at most `regionsPerMail`. */
  regions: MailedRegion[];
  /** How many more regions worsened than the mail lists. */
  more: number;
  links: { map: string; notifications: string; unsubscribe: string };
}

/** The times in the mail are the metropolitan area's, as the index history's days are (ADR 0023). */
const timeZone = "America/Mexico_City";

const texts = {
  es: {
    subject: (phenomenon: string, count: number) =>
      count === 1 ? `${phenomenon} empeoró en una región` : `${phenomenon} empeoró en ${count} regiones`,
    intro: (phenomenon: string, at: string) => `El índice de ${phenomenon} empeoró en estas regiones en el cálculo del ${at}:`,
    more: (count: number) => (count === 1 ? "y 1 región más." : `y ${count} regiones más.`),
    map: "Ver el mapa",
    notifications: "Tus notificaciones",
    unsubscribe: "Dejar de recibir estos correos",
    why: "Recibes este correo porque sigues este fenómeno en Phenomena Atlas.",
  },
  en: {
    subject: (phenomenon: string, count: number) =>
      count === 1 ? `${phenomenon} got worse in one region` : `${phenomenon} got worse in ${count} regions`,
    intro: (phenomenon: string, at: string) => `The index of ${phenomenon} got worse in these regions in the computation of ${at}:`,
    more: (count: number) => (count === 1 ? "and 1 more region." : `and ${count} more regions.`),
    map: "See the map",
    notifications: "Your notifications",
    unsubscribe: "Stop getting these mails",
    why: "You get this mail because you follow this phenomenon on Phenomena Atlas.",
  },
} as const;

/** The mail that tells one account which regions of a phenomenon it follows got worse, in its language. */
export function indexWorsenedMail(mail: IndexWorsenedMail): MailMessage {
  const t = texts[mail.locale];
  const number = new Intl.NumberFormat(mail.locale, { maximumFractionDigits: 3 });
  const at = new Intl.DateTimeFormat(mail.locale, { dateStyle: "long", timeStyle: "short", timeZone }).format(mail.computedAt);
  const lines = mail.regions.map((region) => ({
    name: region.name,
    from: number.format(region.previousValue),
    to: number.format(region.newValue),
  }));
  const total = mail.regions.length + mail.more;

  const subject = t.subject(mail.phenomenonName, total);
  const intro = t.intro(mail.phenomenonName, at);
  const text = [
    intro,
    "",
    ...lines.map(({ name, from, to }) => `- ${name}: ${from} -> ${to}`),
    ...(mail.more > 0 ? [t.more(mail.more)] : []),
    "",
    `${t.map}: ${mail.links.map}`,
    `${t.notifications}: ${mail.links.notifications}`,
    "",
    t.why,
    `${t.unsubscribe}: ${mail.links.unsubscribe}`,
  ].join("\n");
  const html = [
    // Inline styles, since many mail clients drop style sheets.
    `<div style="font-family: system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; line-height: 1.5; color: #1f2933;">`,
    `<p>${escape(intro)}</p>`,
    "<ul>",
    ...lines.map(({ name, from, to }) => `<li>${escape(name)}: ${escape(from)} &rarr; ${escape(to)}</li>`),
    "</ul>",
    ...(mail.more > 0 ? [`<p>${escape(t.more(mail.more))}</p>`] : []),
    `<p><a href="${escape(mail.links.map)}">${t.map}</a> &middot; <a href="${escape(mail.links.notifications)}">${t.notifications}</a></p>`,
    `<p style="font-size: 13px; color: #52606d;">${t.why} <a href="${escape(mail.links.unsubscribe)}">${t.unsubscribe}</a></p>`,
    "</div>",
  ].join("\n");

  return { to: mail.to, subject, text, html };
}

function escape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
