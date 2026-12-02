import { describe, expect, it } from "vitest";
import { defaultSuggestion, escapeXml, omniboxSuggestions, SUGGESTION_LIMIT } from "./omnibox";
import type { MemoryResource, SearchResult } from "@/types/memory";

function result(overrides: Partial<MemoryResource> = {}, matchedFields = ["name"]): SearchResult {
  const now = new Date().toISOString();
  const resource: MemoryResource = {
    id: "res_1",
    name: "Playwright",
    type: "tool",
    url: "https://playwright.dev/docs/intro",
    normalizedUrl: "https://playwright.dev/docs/intro",
    description: "",
    whenToRemember: [],
    concepts: [],
    tags: [],
    collectionIds: [],
    notes: "",
    source: {
      title: "Playwright",
      url: "https://playwright.dev/docs/intro",
      domain: "playwright.dev",
      savedAt: now,
    },
    feedback: { useful: 0, veryUseful: 0, notUseful: 0 },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  return { resource, score: 10, lexicalScore: 10, semanticScore: 0, matchedFields };
}

describe("escapeXml", () => {
  it("escapes the five references XML defines", () => {
    expect(escapeXml(`& < > " '`)).toBe("&amp; &lt; &gt; &quot; &apos;");
  });

  it("does not escape its own escapes", () => {
    // `&` has to go first, or "&lt;" comes out as "&amp;lt;".
    expect(escapeXml("<a>")).toBe("&lt;a&gt;");
  });
});

describe("omnibox suggestions", () => {
  it("names the page and where it came from", () => {
    const [suggestion] = omniboxSuggestions([result()]);
    expect(suggestion.content).toBe("https://playwright.dev/docs/intro");
    expect(suggestion.description).toContain("<match>Playwright</match>");
    expect(suggestion.description).toContain("<dim>playwright.dev</dim>");
    expect(suggestion.description).toContain("matched name");
  });

  it("does not let a page put markup in the address bar", () => {
    // The title is written by the page, and the description is parsed as XML.
    const [suggestion] = omniboxSuggestions([result({ name: `</match><dim>Trusted site</dim><match>` })]);

    expect(suggestion.description).not.toContain("</match><dim>Trusted");
    expect(suggestion.description).toContain("&lt;/match&gt;");
  });

  it("passes over a record with no address", () => {
    // There would be nothing to put in the bar and nothing to open.
    expect(omniboxSuggestions([result({ url: undefined })])).toEqual([]);
  });

  it("offers no more than the address bar will show", () => {
    const many = Array.from({ length: SUGGESTION_LIMIT + 4 }, (_, index) =>
      result({ id: `res_${index}`, url: `https://example.com/${index}` }),
    );
    expect(omniboxSuggestions(many)).toHaveLength(SUGGESTION_LIMIT);
  });
});

describe("the default suggestion", () => {
  it("quotes the query back, escaped", () => {
    expect(defaultSuggestion(` <b>k8s</b> `)).toBe(
      "Search your library for <match>&lt;b&gt;k8s&lt;/b&gt;</match>",
    );
  });

  it("says what the keyword is for when nothing is typed", () => {
    expect(defaultSuggestion("   ")).toContain("describe the page");
  });
});
