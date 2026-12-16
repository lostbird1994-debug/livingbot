import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("lingui catalogs", () => {
  it("translates sign-out failures in every supported language", () => {
    for (const locale of ["zh-CN"]) {
      const catalog = readFileSync(
        fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url)),
        "utf8",
      );
      const entry = catalog
        .split("\n\n")
        .find((block) => block.includes('msgid "Could not log out. Try again."\n'));
      const translated = entry?.split("msgstr ")[1];
      expect(translated, locale).toBeTruthy();
      expect(translated, locale).not.toBe('""');
      expect(translated, locale).not.toBe('"Could not log out. Try again."');
    }
  });
});
