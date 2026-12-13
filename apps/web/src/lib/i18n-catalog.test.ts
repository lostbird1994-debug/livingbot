import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { i18n } from "@lingui/core";
import { formatter } from "@lingui/format-po";
import { RUN_ERROR_LIMIT_MESSAGES } from "@livingbot/core";
import { describe, expect, it } from "vitest";
import { UI_LOCALES } from "./ui-locale";

const catalogPath = (locale: string) =>
  fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url));

const readCatalog = (locale: string) => readFileSync(catalogPath(locale), "utf8");

async function parseCatalog(locale: string) {
  const filename = catalogPath(locale);
  return await formatter().parse(readCatalog(locale), { locale, sourceLocale: "en", filename });
}

/** The catalog every string in the source must be translated into. */
const TRANSLATED_LOCALES = UI_LOCALES.filter((locale) => locale !== "en");

function entry(catalog: string, message: string): string | undefined {
  const needle = `msgid ${JSON.stringify(message)}\n`;
  return catalog
    .split("\n\n")
    .find((block) => block.includes(needle))
    ?.split("msgstr ")[1];
}

describe("lingui catalogs", () => {
  it("translates every message the source asks for", () => {
    for (const locale of TRANSLATED_LOCALES) {
      const catalog = readCatalog(locale);
      const untranslated = catalog
        .split("\n\n")
        .filter((block) => /^msgid ".+"$/m.test(block) && /^msgstr ""$/m.test(block))
        .map((block) => /^msgid "(.*)"$/m.exec(block)?.[1]);
      // A missing translation reaches the reader as a raw message id, not English.
      expect(untranslated, locale).toEqual([]);
    }
  });

  it("keeps source placeholders and JSX markers in every translation", async () => {
    const source = await parseCatalog("en");
    const markers = (value: string) =>
      [...new Set(value.match(/\{\w+(?=\s*[,}])|<\/?\d+\s*\/?>/g) ?? [])].sort();
    for (const locale of TRANSLATED_LOCALES) {
      const translated = await parseCatalog(locale);
      expect(Object.keys(translated).sort(), locale).toEqual(Object.keys(source).sort());
      for (const [id, entry] of Object.entries(source)) {
        const message = entry.message ?? entry.translation ?? id;
        const translation = translated[id]?.translation;
        if (!translation?.trim()) continue;
        expect(markers(translation), `${locale}: ${message}`).toEqual(markers(message));
      }
    }
  });

  it("localizes provider error guidance", () => {
    const messages = [
      ...Object.values(RUN_ERROR_LIMIT_MESSAGES).flatMap(Object.values),
      "{summary} Your backup models also failed.",
      "{summary} No backup model was usable for this request.",
      "{summary} Backup models failed or were unavailable for this request.",
      "Your OpenRouter",
      "Your OpenAI",
      "Your Anthropic",
      "Your model provider",
      "The model provider returned an error.",
      "Connect a model in Settings before running bots.",
      "Connect your own API key in Models or choose LivingBot credits in Billing.",
      "{provider} is rate limiting requests. Try again shortly.",
      "{summary} Resets {date}.",
      "{provider} rejected the API key. Check your connection settings.",
      "{provider} can't run this model.",
      "{provider} took too long to respond. Try again.",
      "{provider} is overloaded right now. Try again in a moment.",
      "{provider} couldn't be reached. Check that it's running.",
      "This conversation is too long for the model. Retrying won't help. Start a new chat or shorten your message.",
      "Details",
    ];
    for (const locale of TRANSLATED_LOCALES) {
      const catalog = readCatalog(locale);
      for (const message of messages) {
        const translated = entry(catalog, message);
        expect(translated, `${locale}: ${message}`).toBeTruthy();
        expect(translated, `${locale}: ${message}`).not.toBe('""');
        for (const placeholder of message.match(/\{\w+\}/g) ?? []) {
          expect(translated, `${locale}: ${message}`).toContain(placeholder);
        }
      }
    }
  });

  it("translates bot settings labels and keeps their placeholders", () => {
    for (const locale of TRANSLATED_LOCALES) {
      const catalog = readCatalog(locale);
      for (const message of [
        "Advanced",
        "Appearance",
        "When it finishes or needs input",
        "Model",
        "Edit name",
        "How other bots see it",
        "Memory scope",
        "Read replies aloud",
        "Manage the bots it creates",
        "Voice",
        "Permissions",
        "Skills",
      ]) {
        const translated = entry(catalog, message);
        expect(translated, `${locale}: ${message}`).toMatch(/".+"/);
        expect(translated?.match(/\{\w+\}/g) ?? [], `${locale}: ${message}`).toEqual(
          message.match(/\{\w+\}/g) ?? [],
        );
      }
    }
  });

  it("names a fixed minute every few hours", () => {
    for (const locale of TRANSLATED_LOCALES) {
      expect(entry(readCatalog(locale), "Every {n} hours at :{minute}"), locale).toMatch(
        /".*\{n\}.*\{minute\}.*"/,
      );
    }
  });

  it("translates command credential controls", () => {
    for (const locale of UI_LOCALES) {
      const catalog = readCatalog(locale);
      for (const message of [
        "Command variable",
        "Available to shell commands as {commandVariable}",
        "{commandVariable} is reserved and cannot be used as a command variable. Choose another name.",
        "Show",
        "Hide",
        "Could not show the credential",
      ]) {
        const translated = entry(catalog, message);
        expect(translated, `${locale}: ${message}`).toMatch(/".+"/);
        if (message.includes("{commandVariable}")) {
          expect(translated, `${locale}: ${message}`).toContain("{commandVariable}");
        }
      }
    }
  });

  it("translates model connection preflight feedback", () => {
    const messages = [
      "A subscription credential is stored securely.",
      'Model "{modelId}" was not listed.',
      "Models list OK. {modelCount, plural, one {# model} other {# models}} available. " +
        "Chat was not tested.",
      "Connection test failed.",
      "Test API key",
      "Testing…",
    ];
    for (const locale of TRANSLATED_LOCALES) {
      const catalog = readCatalog(locale);
      for (const message of messages) {
        const translated = entry(catalog, message);
        expect(translated, `${locale}: ${message}`).toBeTruthy();
        expect(translated, `${locale}: ${message}`).not.toBe('""');
        expect(translated, `${locale}: ${message}`).not.toBe(JSON.stringify(message));
        if (message.includes("{modelId}")) expect(translated).toContain("{modelId}");
        if (message.includes("{modelCount")) {
          expect(translated).toContain("{modelCount, plural,");
          expect(translated).toContain("#");
        }
      }
    }
  });

  it("counts peer exchanges in the reader's own words", () => {
    const message = "{count, plural, one {# message with {peer}} other {# messages with {peer}}}";
    for (const locale of TRANSLATED_LOCALES) {
      const catalog = readCatalog(locale);
      for (const id of [message, "Close"]) {
        const translation = entry(catalog, id)?.match(/^"(.+)"/)?.[1];
        expect(translation, `${locale}: ${id}`).toBeTruthy();
        expect(translation, `${locale}: ${id}`).not.toBe(id);
        i18n.load(locale, { [id]: translation ?? "" });
      }
      i18n.activate(locale);
      for (const count of [2, 5, 21]) {
        const label = i18n._({ id: message, values: { count, peer: "Writer" } });
        expect(label).toContain("Writer");
        expect(label).toContain(String(count));
        expect(label).not.toContain("{peer}");
      }
    }
  });
});
