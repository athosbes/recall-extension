// What a second language needs in order not to rot.
//
// TypeScript already refuses a key the English catalogue does not have, so
// nothing here re-checks that. What it cannot see is the other catalogue, the
// manifest, the content script, or a key that nothing uses any more — and those
// are exactly the four ways a translation goes stale without anybody noticing.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ENGLISH, plural, t, type Catalogue } from "./i18n";

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const LOCALES = path.join(ROOT, "client", "public", "_locales");

function catalogue(locale: string): Catalogue {
  return JSON.parse(readFileSync(path.join(LOCALES, locale, "messages.json"), "utf8"));
}

/** Every locale that ships, read off the folder rather than listed here. */
const LOCALE_NAMES = readdirSync(LOCALES);

/** `$1`, `$2`… in the order they appear. */
function placeholders(message: string): string[] {
  return [...message.matchAll(/\$(\d)/g)].map((match) => match[0]).sort();
}

/** Every source file that could mention a key. */
function sourceFiles(): string[] {
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(target);
      } else if (/\.(ts|tsx|mjs|js|json)$/.test(entry.name)) {
        found.push(target);
      }
    }
  };
  walk(path.join(ROOT, "client", "src"));
  walk(path.join(ROOT, "scripts"));
  found.push(path.join(ROOT, "client", "public", "content.js"));
  found.push(path.join(ROOT, "client", "public", "manifest.json"));
  return found;
}

const SOURCE = sourceFiles()
  .filter((file) => !file.includes("_locales"))
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");

describe("the message catalogues", () => {
  it("ships more than one language, which is the whole point", () => {
    expect(LOCALE_NAMES).toContain("en");
    expect(LOCALE_NAMES).toContain("pt_BR");
  });

  it.each(LOCALE_NAMES)("%s has exactly the keys English has", (locale) => {
    const theirs = Object.keys(catalogue(locale)).sort();
    expect(theirs).toEqual(Object.keys(ENGLISH).sort());
  });

  it.each(LOCALE_NAMES)("%s leaves no message empty", (locale) => {
    const empty = Object.entries(catalogue(locale))
      .filter(([, entry]) => !entry.message.trim())
      .map(([key]) => key);
    expect(empty).toEqual([]);
  });

  // A translation that drops a `$1` renders a sentence with a hole in it, and
  // one that invents a `$2` prints the placeholder as literal text.
  it.each(LOCALE_NAMES)("%s uses the same placeholders as English", (locale) => {
    const theirs = catalogue(locale);
    const wrong = Object.entries(ENGLISH)
      .filter(([key, entry]) => {
        const mine = placeholders(entry.message).join(",");
        return placeholders(theirs[key].message).join(",") !== mine;
      })
      .map(([key]) => key);
    expect(wrong).toEqual([]);
  });

  // The one check TypeScript cannot do: a key that was used once, replaced, and
  // left behind in two catalogues for somebody to translate again.
  it("has no key that nothing refers to", () => {
    const unused = Object.keys(ENGLISH).filter(
      // Two shapes: `t("key")` in code, and `__MSG_key__` in the manifest,
      // which is how Chrome refers to one.
      (key) => !SOURCE.includes(`"${key}"`) && !SOURCE.includes(`__MSG_${key}__`),
    );
    expect(unused).toEqual([]);
  });

  // The manifest's own fields are read by Chrome, not by this code, so a typo
  // there is invisible to the compiler and fatal to the install.
  it("defines every message the manifest asks for", () => {
    const manifest = readFileSync(path.join(ROOT, "client", "public", "manifest.json"), "utf8");
    const asked = [...manifest.matchAll(/__MSG_(\w+)__/g)].map((match) => match[1]);

    expect(asked.length).toBeGreaterThan(0);
    for (const key of asked) expect(ENGLISH[key]?.message).toBeTruthy();
  });

  // The content script is plain JavaScript with no compiler watching it.
  it("defines every message the content script asks for", () => {
    const content = readFileSync(path.join(ROOT, "client", "public", "content.js"), "utf8");
    const asked = [...content.matchAll(/message\("(\w+)"\)/g)].map((match) => match[1]);

    expect(asked.length).toBeGreaterThan(0);
    for (const key of asked) expect(ENGLISH[key]?.message).toBeTruthy();
  });
});

describe("reading a message", () => {
  // jsdom has no `chrome.i18n`, which is the fallback path — and the one the
  // extension itself takes whenever the loaded locale is missing a key.
  it("falls back to English rather than to nothing", () => {
    expect(t("popupSaved")).toBe(ENGLISH.popupSaved.message);
  });

  it("fills positional placeholders", () => {
    expect(t("searchNothingMatched", "indexes")).toContain("indexes");
    expect(t("filterCount", 3, 40)).toBe("3 of 40");
  });

  it("leaves a placeholder alone when nothing was passed for it", () => {
    expect(t("filterCount")).toBe("$1 of $2");
  });

  it("picks the singular only for one", () => {
    expect(plural(1, "searchResultCountOne", "searchResultCountMany")).toBe("1 match");
    expect(plural(0, "searchResultCountOne", "searchResultCountMany")).toBe("0 matches");
    expect(plural(7, "searchResultCountOne", "searchResultCountMany")).toBe("7 matches");
  });
});
