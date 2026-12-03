// The rule that keeps dark mode working: components name tokens, not colours.
//
// Dark mode did not exist before this increment, and the reason was not the
// provider — it was 220 hex literals spread across twelve component files. A
// palette that lives in CSS custom properties can be swapped; a literal cannot,
// and one `#FBF8F1` left behind is a white rectangle in a dark window.
//
// So this is the check that would have caught the original state, and will
// catch the next literal somebody pastes in.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = path.resolve(import.meta.dirname, "..");

/**
 * Everything this project writes, which is not everything it ships.
 *
 * `components/ui/` is vendored shadcn — it is styled with the template's own
 * `bg-background` / `text-foreground` tokens, which `index.css` defines for
 * both schemes, and rewriting those files by hand is how you lose the ability
 * to update them.
 */
function ourFiles(): string[] {
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        // `background/` draws nothing: the service worker has no stylesheet,
        // and the one colour it sets is the badge's, which Chrome paints on its
        // own toolbar. See the note on BADGE_COLOR for why that cannot be a
        // token.
        if (!["ui", "test", "background"].includes(entry.name)) walk(target);
      } else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test.")) {
        found.push(target);
      }
    }
  };
  walk(SOURCE);
  return found;
}

/** `#fff`, `#597c62`, `rgb(…)`, `hsl(…)` — any colour written out in full. */
const LITERAL_COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/;

/**
 * Tailwind's own palette, which is a literal by another name: `bg-white` is
 * `#fff` in both schemes, and so is every `bg-slate-50` or `text-red-500`.
 *
 * `text-white` and `bg-black/40` are the exceptions, and the only two. Neither
 * is a colour for a scheme to flip: the white is the label on `moss`, `ember`
 * and the scrim, all of which stay dark in both schemes, and the scrim itself
 * is a shade over a screenshot rather than a surface of the UI. A paired token
 * (`moss-ink`) exists for the opposite case — green *as* text, which does have
 * to change.
 */
const TAILWIND_COLOUR =
  /\b(?:bg|text|border|ring|from|via|to|decoration|outline|shadow|fill|stroke|divide|accent|caret|placeholder)-(?:white|black|slate|gray|grey|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)\b/;

function offendersIn(file: string, pattern: RegExp): string[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => pattern.test(line) && !line.includes("text-white") && !line.includes("bg-black/"))
    .map(({ line, number }) => `${path.relative(SOURCE, file)}:${number} ${line.trim()}`);
}

describe("the palette", () => {
  it("has no colour literal left in a component", () => {
    const offenders = ourFiles().flatMap((file) => offendersIn(file, LITERAL_COLOUR));
    expect(offenders).toEqual([]);
  });

  it("borrows nothing from Tailwind's own palette", () => {
    const offenders = ourFiles().flatMap((file) => offendersIn(file, TAILWIND_COLOUR));
    expect(offenders).toEqual([]);
  });

  // Every token a component can name has to resolve in both schemes, or the
  // utility renders as nothing at all. Checked against both dark blocks: the
  // media query is what the first frame uses, the class is what the choice in
  // Settings writes, and a token in only one of them is a colour that changes
  // when the page finishes loading.
  it("gives every token of its own a value in both schemes", () => {
    const css = readFileSync(path.join(SOURCE, "index.css"), "utf8");

    const light = css.slice(css.indexOf("/* Recall's palette"), css.indexOf("@media (prefers-color-scheme"));
    const media = css.slice(css.indexOf("@media (prefers-color-scheme"), css.indexOf(":root.dark"));
    const chosen = css.slice(css.indexOf(":root.dark"));

    const tokens = [...light.matchAll(/^\s+--([\w-]+):/gm)].map((match) => match[1]);
    expect(tokens.length).toBeGreaterThan(15);

    for (const token of tokens) {
      expect(media, `--${token} is missing from the pre-paint scheme`).toContain(`--${token}:`);
      expect(chosen, `--${token} is missing from the chosen dark scheme`).toContain(`--${token}:`);
    }
  });

  // The utilities a component writes (`bg-paper`) only exist because of the
  // `@theme inline` mapping, and a token with no mapping is a class that
  // silently does nothing.
  it("exposes every token as a utility", () => {
    const css = readFileSync(path.join(SOURCE, "index.css"), "utf8");
    const light = css.slice(css.indexOf("/* Recall's palette"), css.indexOf("@media (prefers-color-scheme"));
    const tokens = [...light.matchAll(/^\s+--([\w-]+):/gm)].map((match) => match[1]);

    for (const token of tokens) {
      expect(css, `--${token} is not exposed as a utility`).toContain(`--color-${token}: var(--${token})`);
    }
  });
});
