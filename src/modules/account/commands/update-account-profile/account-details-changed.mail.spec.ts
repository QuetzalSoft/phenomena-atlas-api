import { describe, expect, it } from "vitest";
import { accountDetailsChangedMails } from "./account-details-changed.mail.js";

const before = { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" };

describe("the mail telling someone an admin changed their details", () => {
  it("is not sent when nothing changed", () => {
    expect(accountDetailsChangedMails(before, { ...before })).toEqual([]);
  });

  it("goes to the address when only names changed, and lists only what changed", () => {
    const mails = accountDetailsChangedMails(before, { ...before, lastName: "Byron" });

    expect(mails.map(({ to }) => to)).toEqual(["ada@example.com"]);
    expect(mails[0]?.text).toContain("- Last name: Lovelace -> Byron");
    expect(mails[0]?.text).not.toContain("First name");
    expect(mails[0]?.text).not.toContain("Email");
  });

  it("goes to the new and the previous address when the email changed", () => {
    const mails = accountDetailsChangedMails(before, { ...before, email: "ada@new.example.com" });

    expect(mails.map(({ to }) => to)).toEqual(["ada@new.example.com", "ada@example.com"]);
  });

  it("goes only to the new address of an account that had none", () => {
    const mails = accountDetailsChangedMails({}, before);

    expect(mails.map(({ to }) => to)).toEqual(["ada@example.com"]);
    expect(mails[0]?.text).toContain("- Email: (none) -> ada@example.com");
  });

  it("escapes the details in its HTML", () => {
    const [mail] = accountDetailsChangedMails(before, { ...before, firstName: `<b>"A&a"</b>` });

    expect(mail?.html).toContain("Ada &rarr; &lt;b&gt;&quot;A&amp;a&quot;&lt;/b&gt;");
  });
});
