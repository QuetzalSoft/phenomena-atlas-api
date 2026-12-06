import { describe, expect, it } from "vitest";
import { type IndexWorsenedMail, indexWorsenedMail } from "./index-worsened.mail.js";

const mail = (overrides: Partial<IndexWorsenedMail> = {}): IndexWorsenedMail => ({
  to: "erin@example.com",
  locale: "es",
  phenomenonName: "Robos <a casa>",
  computedAt: new Date("2026-12-10T18:30:00Z"),
  regions: [
    { name: "Centro", previousValue: 1, newValue: 4.25 },
    { name: "Oeste", previousValue: 0, newValue: 3 },
  ],
  more: 0,
  links: { map: "https://atlas.example/?phenomenon=7", notifications: "https://atlas.example/notifications", unsubscribe: "https://atlas.example/unsubscribe?token=a.b" },
  ...overrides,
});

describe("indexWorsenedMail", () => {
  it("lists the regions with their values and links, in Spanish", () => {
    const message = indexWorsenedMail(mail());
    expect(message.to).toBe("erin@example.com");
    expect(message.subject).toBe("Robos <a casa> empeoró en 2 regiones");
    expect(message.text).toContain("10 de diciembre de 2026");
    expect(message.text).toContain("- Centro: 1 -> 4,25");
    expect(message.text).toContain("- Oeste: 0 -> 3");
    expect(message.text).toContain("Ver el mapa: https://atlas.example/?phenomenon=7");
    expect(message.text).toContain("Tus notificaciones: https://atlas.example/notifications");
    expect(message.text).toContain("Dejar de recibir estos correos: https://atlas.example/unsubscribe?token=a.b");
    expect(message.text).not.toContain("más");
    expect(message.html).toContain("Robos &lt;a casa&gt;");
    expect(message.html).not.toContain("<a casa>");
  });

  it("says how many more regions worsened, in English", () => {
    const message = indexWorsenedMail(mail({ locale: "en", more: 3 }));
    expect(message.subject).toBe("Robos <a casa> got worse in 5 regions");
    expect(message.text).toContain("- Centro: 1 -> 4.25");
    expect(message.text).toContain("and 3 more regions.");
    expect(message.text).toContain("Stop getting these mails: https://atlas.example/unsubscribe?token=a.b");
    expect(message.html).toContain("and 3 more regions.");
  });

  it("speaks of one region in the singular", () => {
    const one = { regions: [{ name: "Centro", previousValue: 1, newValue: 4 }] };
    expect(indexWorsenedMail(mail(one)).subject).toBe("Robos <a casa> empeoró en una región");
    expect(indexWorsenedMail(mail({ ...one, locale: "en" })).subject).toBe("Robos <a casa> got worse in one region");
  });
});
