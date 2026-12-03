import { describe, expect, it } from "vitest";
import { buildResourceDraft, formatCues, parseCues, type PageMetadata } from "./capture";
import { LIMITS } from "./memory";

const tab = { id: 1, url: "https://example.com/article", title: "Tab title" } as chrome.tabs.Tab;

function pageSaid(overrides: Partial<PageMetadata> = {}): PageMetadata {
  return {
    title: "An article",
    url: "https://example.com/article",
    domain: "example.com",
    description: "What the article is about",
    selection: "",
    type: "page",
    concepts: ["indexeddb"],
    tags: ["storage"],
    ...overrides,
  };
}

describe("buildResourceDraft", () => {
  it("keeps what the page said when it is the size of something a person wrote", () => {
    const draft = buildResourceDraft(tab, pageSaid());
    expect(draft.name).toBe("An article");
    expect(draft.description).toBe("What the article is about");
    expect(draft.tags).toEqual(["storage"]);
    expect(draft.concepts).toEqual(["indexeddb"]);
  });

  // The import path capped these; this one did not, so `description` was
  // unbounded — a page could write a megabyte of chosen vocabulary into a
  // record and from there into the subject corpus.
  it("cuts page text to the same lengths the import path enforces", () => {
    const draft = buildResourceDraft(
      tab,
      pageSaid({
        title: "t".repeat(LIMITS.name + 500),
        description: "d".repeat(LIMITS.description + 10_000),
        selection: "s".repeat(LIMITS.description + 10_000),
        tags: Array.from({ length: LIMITS.entries + 20 }, () => "g".repeat(LIMITS.entry + 50)),
        concepts: Array.from({ length: LIMITS.entries + 20 }, () => "c".repeat(LIMITS.entry + 50)),
      }),
    );

    expect(draft.name).toHaveLength(LIMITS.name);
    expect(draft.description).toHaveLength(LIMITS.description);
    expect(draft.source.title).toHaveLength(LIMITS.name);
    expect(draft.source.selection).toHaveLength(LIMITS.description);
    expect(draft.tags).toHaveLength(LIMITS.entries);
    expect(draft.tags.every((tag) => tag.length === LIMITS.entry)).toBe(true);
    expect(draft.concepts).toHaveLength(LIMITS.entries);
    expect(draft.concepts.every((concept) => concept.length === LIMITS.entry)).toBe(true);
  });

  // Nobody has seen any of it yet. The popup flips this when the form is shown
  // and saved; a path that forgets errs towards treating page text as page text.
  it("marks the draft unreviewed", () => {
    expect(buildResourceDraft(tab, pageSaid()).reviewed).toBe(false);
    expect(buildResourceDraft(tab, undefined).reviewed).toBe(false);
  });

  it("falls back to the tab when the page tells us nothing", () => {
    const draft = buildResourceDraft(tab, undefined);
    expect(draft.name).toBe("Tab title");
    expect(draft.normalizedUrl).toBe("https://example.com/article");
    expect(draft.tags).toEqual(["example"]);
  });
});

// The cue field was carried, validated and exported from the start, with no
// surface anywhere. One line per cue is the only mapping that round-trips: a
// comma-separated box would turn "when I set up Postgres, properly" into two
// cues and never give it back.
describe("the cue field, between its array and its text", () => {
  it("reads one cue per line", () => {
    expect(parseCues("next time I set up a database\nwhen Postgres is slow")).toEqual([
      "next time I set up a database",
      "when Postgres is slow",
    ]);
  });

  it("keeps a comma inside a cue", () => {
    expect(parseCues("when I set up Postgres, properly")).toEqual(["when I set up Postgres, properly"]);
  });

  it("round-trips whatever it produced", () => {
    const cues = ["next time I set up a database", "when Postgres is slow"];
    expect(parseCues(formatCues(cues))).toEqual(cues);
  });

  it("drops blank lines and surrounding space rather than storing them", () => {
    expect(parseCues("  first  \n\n\n   \nsecond\n")).toEqual(["first", "second"]);
  });

  it("reads an empty box as no cues at all", () => {
    expect(parseCues("")).toEqual([]);
    expect(parseCues("   \n  ")).toEqual([]);
    expect(formatCues([])).toBe("");
  });

  // The same caps the storage layer applies, applied before the storage layer
  // sees them: a field that is silently cut on save is a field that lies about
  // what you typed.
  it("holds to the stored limits", () => {
    expect(parseCues("x".repeat(LIMITS.entry + 50))[0]).toHaveLength(LIMITS.entry);

    const many = Array.from({ length: LIMITS.entries + 10 }, (_, index) => `cue ${index}`);
    expect(parseCues(many.join("\n"))).toHaveLength(LIMITS.entries);
  });
});
