// What the address bar shows when someone types Recall's keyword.
//
// The suggestions are built here rather than in the service worker because of
// the escaping. Chrome parses a suggestion's `description` as XML so that
// <match>, <dim> and <url> can mark parts of it up — and every string that goes
// into one is text somebody else wrote: the name of a saved page comes from the
// page, and the query comes from whatever was typed. The worker wires this to
// `chrome.omnibox`; this decides what it says.

import type { SearchResult } from "@/types/memory";

/** How many suggestions the address bar is offered. Chrome shows a handful. */
export const SUGGESTION_LIMIT = 6;

/**
 * Escapes text for a suggestion description.
 *
 * An unescaped "<" in a saved page's title is at best a suggestion that fails
 * to render and at worst markup of the page author's choosing in the user's
 * address bar. The five references are the ones XML defines; `&` is replaced
 * first, or it would escape the escapes.
 */
export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** The line shown above the matches, before one is highlighted. */
export function defaultSuggestion(query: string): string {
  const trimmed = query.trim();
  return trimmed
    ? `Search your library for <match>${escapeXml(trimmed)}</match>`
    : "Search your library — describe the page you are looking for";
}

export interface OmniboxSuggestion {
  /** Shown in the address bar while highlighted, and handed back on enter. */
  content: string;
  description: string;
}

/**
 * Turns search results into suggestions.
 *
 * `content` is the page's own address, for two reasons: it is what the address
 * bar displays while a suggestion is highlighted, where an internal id would
 * read as a malfunction — and it is what comes back on enter, so the handler
 * has the single value it needs both to open the page and to find the record it
 * belongs to.
 *
 * Which is also why a record without an address is passed over: there would be
 * nothing to show and nothing to open. A note saved with no URL is one.
 */
export function omniboxSuggestions(results: SearchResult[]): OmniboxSuggestion[] {
  const suggestions: OmniboxSuggestion[] = [];

  for (const { resource, matchedFields } of results) {
    if (!resource.url) continue;

    const where = resource.source?.domain ? ` <dim>${escapeXml(resource.source.domain)}</dim>` : "";
    // The same explanation the library gives for a match, for the same reason:
    // it is the difference between a ranked list and an arbitrary one.
    const why = matchedFields.length ? ` <dim>— matched ${escapeXml(matchedFields.join(", "))}</dim>` : "";

    suggestions.push({
      content: resource.url,
      description: `<match>${escapeXml(resource.name)}</match>${where}${why}`,
    });

    if (suggestions.length >= SUGGESTION_LIMIT) break;
  }

  return suggestions;
}
