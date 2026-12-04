import { describe, expect, it } from "vitest";
import { defaultLocale, isLocale, localeOf } from "./locale.js";

describe("locale", () => {
  it("knows the product's languages", () => {
    expect(isLocale("es")).toBe(true);
    expect(isLocale("en")).toBe(true);
    expect(isLocale("fr")).toBe(false);
    expect(isLocale(undefined)).toBe(false);
    expect(defaultLocale).toBe("es");
  });

  it("reduces a language tag to one of them", () => {
    expect(localeOf("en")).toBe("en");
    expect(localeOf("es-MX")).toBe("es");
    expect(localeOf("EN_us")).toBe("en");
    expect(localeOf(" es ")).toBe("es");
  });

  it("gives nothing for a tag that is not one of them", () => {
    expect(localeOf("fr")).toBeUndefined();
    expect(localeOf("")).toBeUndefined();
    expect(localeOf(42)).toBeUndefined();
    expect(localeOf(undefined)).toBeUndefined();
  });
});
