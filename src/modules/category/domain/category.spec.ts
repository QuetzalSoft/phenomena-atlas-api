import { describe, expect, it } from "vitest";
import { categoryNameKey, normalizeCategoryName } from "./category.js";

describe("category names", () => {
  it("are saved trimmed, with every run of spaces reduced to one", () => {
    expect(normalizeCategoryName("  Agua   y\tsaneamiento ")).toBe("Agua y saneamiento");
  });

  it("compare equal ignoring case, accents and repeated spaces", () => {
    expect(categoryNameKey("violéncia ")).toBe(categoryNameKey("Violencia"));
    expect(categoryNameKey("SALUD  PÚBLICA")).toBe(categoryNameKey("Salud pública"));
    expect(categoryNameKey("Niñez")).toBe("ninez");
  });

  it("keep different words apart", () => {
    expect(categoryNameKey("Violencia")).not.toBe(categoryNameKey("Violensia"));
  });
});
