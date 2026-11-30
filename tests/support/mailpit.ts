import { inject } from "vitest";

/** The SMTP settings that send the API's mail to the test Mailpit, as environment variables. */
export function testMailEnv(): Record<string, string> {
  const { host, port } = inject("mailpitSmtp");
  return { SMTP_HOST: host, SMTP_PORT: String(port), SMTP_FROM: "no-reply@tests.phenomena-atlas.local" };
}

/** A mail as Mailpit shows it. */
export interface CaughtMail {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
}

interface Summary {
  ID: string;
}

/**
 * The mail Mailpit has caught for that address, oldest first. Specs run in parallel against
 * one Mailpit, so each looks only at addresses no other spec sends to.
 */
export async function mailTo(address: string): Promise<CaughtMail[]> {
  const search = await mailpit<{ messages: Summary[] }>(`/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`);
  const mails = await Promise.all(
    search.messages.map(async ({ ID }) => {
      const message = await mailpit<{
        From: { Address: string };
        To: { Address: string }[];
        Subject: string;
        Text: string;
        HTML: string;
      }>(`/api/v1/message/${ID}`);
      return {
        from: message.From.Address,
        to: message.To.map(({ Address }) => Address),
        subject: message.Subject,
        text: message.Text,
        html: message.HTML,
      };
    }),
  );
  // Mailpit lists the newest first.
  return mails.reverse();
}

/** Waits until Mailpit has caught `count` mails for the address, and returns them. */
export async function waitForMailTo(address: string, count = 1, timeoutMs = 20_000): Promise<CaughtMail[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const mails = await mailTo(address);
    if (mails.length >= count || Date.now() > deadline) {
      return mails;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function mailpit<T>(path: string): Promise<T> {
  const response = await fetch(`${inject("mailpitUrl")}${path}`);
  if (!response.ok) {
    throw new Error(`Mailpit answered ${response.status} to ${path}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}
