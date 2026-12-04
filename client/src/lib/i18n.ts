// Every string the user reads, by key.
//
// `chrome.i18n` is the platform's answer and the only one that works for the
// parts of the UI this extension does not draw — the name in chrome://extensions,
// the context menu, the action's tooltip — so it is the mechanism here too,
// rather than a second one for React.
//
// The catalogues live in `client/public/_locales/<locale>/messages.json`, which
// is where Chrome insists on finding them, and this file imports the English one
// through the `@locales` alias. One copy, read twice, instead of two that drift.
//
// Two reasons for the fallback, and the second is the real one:
//
//   1. jsdom has no `chrome.i18n`, so without it every component test would
//      assert on key names.
//   2. `getMessage` returns an empty string for a key the loaded locale does not
//      have. A missing translation should show English, not nothing — and
//      "nothing" is exactly what an empty string renders as.
//
// The locale is the browser's, not ours: Chrome picks it from the UI language
// and an extension cannot override it. There is deliberately no language picker
// in Settings for that reason.

import en from "@locales/en/messages.json";
import { api } from "@/lib/platform";

/** Every key in the English catalogue, which is the one that must be complete. */
export type MessageKey = keyof typeof en;

/** A catalogue as Chrome reads it. */
export type Catalogue = Record<string, { message: string; description?: string }>;

export const ENGLISH: Catalogue = en;

/**
 * Fills `$1`, `$2`… the way `chrome.i18n.getMessage` does.
 *
 * Only used by the fallback: Chrome does the substitution itself when it answers.
 */
function substitute(message: string, substitutions: string[]): string {
  return message.replace(/\$(\d)/g, (whole, index: string) => {
    const value = substitutions[Number(index) - 1];
    return value === undefined ? whole : value;
  });
}

/**
 * The text for a key, in the browser's language where there is one.
 *
 * Placeholders are positional (`$1`), as the platform defines them — named
 * placeholders would need a `placeholders` block per message in every
 * catalogue, which is a lot of ceremony for "a count goes here".
 */
export function t(key: MessageKey, ...substitutions: (string | number)[]): string {
  const values = substitutions.map(String);

  const fromBrowser = api.i18n?.getMessage(key, values);
  if (fromBrowser) return fromBrowser;

  const fallback = ENGLISH[key]?.message;
  return fallback === undefined ? key : substitute(fallback, values);
}

/** `one` when the count is 1, `many` otherwise. English and Portuguese agree here. */
export function plural(count: number, one: MessageKey, many: MessageKey): string {
  return t(count === 1 ? one : many, count);
}
