// The rule that keeps the second language honest: components name keys, not
// sentences.
//
// A catalogue is easy to add and easy to half-use. One `<p>` left as prose is
// an English sentence in the middle of a Portuguese window, and nothing else in
// the suite would notice — every component test reads English, because the
// fallback is English.
//
// So this is the check: no user-visible text written in a component file. It is
// deliberately narrow, because a noisy guard gets deleted. It looks at the two
// places text reaches a person — a JSX text node, and the attributes a screen
// reader reads out.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = path.resolve(import.meta.dirname, "..");

/**
 * The one string a component may still spell out.
 *
 * `https://…` is a URL's own shape rather than a sentence; it reads the same in
 * every language, and putting it in a catalogue invites somebody to translate
 * the scheme.
 */
const ALLOWED = ["https://…"];

function ourComponents(): string[] {
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        // `ui/` is vendored shadcn, `test/` is doubles nobody reads.
        if (!["ui", "test"].includes(entry.name)) walk(target);
      } else if (entry.name.endsWith(".tsx") && !entry.name.includes(".test.")) {
        found.push(target);
      }
    }
  };
  walk(SOURCE);
  return found;
}

/** Two or more words between tags: `>Save to Recall<`. */
const JSX_TEXT = />\s*([A-Za-z][\w'’,.!?-]*(?:\s+[A-Za-z][\w'’,.!?-]*)+)\s*</g;

/** What assistive technology reads, which is text whether or not it is drawn. */
const SPOKEN_ATTRIBUTE = /(?:placeholder|aria-label|title|alt)="([^"]{3,})"/g;

function textIn(file: string): string[] {
  const found: string[] = [];

  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, index) => {
      const trimmed = line.trim();
      // Comments explain the code to the next reader, not the UI to the user.
      if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;

      for (const pattern of [JSX_TEXT, SPOKEN_ATTRIBUTE]) {
        for (const match of line.matchAll(pattern)) {
          if (ALLOWED.includes(match[1])) continue;
          found.push(`${path.relative(SOURCE, file)}:${index + 1} ${match[1]}`);
        }
      }
    });

  return found;
}

describe("the strings in a component", () => {
  it("are all keys into the catalogue", () => {
    const offenders = ourComponents().flatMap(textIn);
    expect(offenders).toEqual([]);
  });

  // The guard is only worth having if it would catch the thing it is for.
  it("would catch a sentence written in a component", () => {
    const pattern = new RegExp(JSX_TEXT.source, "g");
    expect([...'<p className="x">Everything stays on this device.</p>'.matchAll(pattern)]).toHaveLength(1);
    expect([...'<p>{t("popupFooter")}</p>'.matchAll(pattern)]).toHaveLength(0);
  });
});
