import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildResourceDraft, formatCues, parseCues, readPageMetadata, type PageMetadata } from "./capture";
import { LIMITS } from "./memory";
import { installChrome, uninstallChrome } from "@/test/chrome";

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
    // What a page returns when the body was not asked for, which is the
    // default: the setting is off and the request says so.
    pageText: "",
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

describe("the text of the page", () => {
  afterEach(() => {
    uninstallChrome();
  });

  // The body is read only when the message asks for it, and the message is
  // what carries the setting into a script that cannot read `chrome.storage`.
  // If this ever stopped being passed through, the feature would not break —
  // it would quietly start storing page bodies for everyone.
  it("is asked for only when the caller says so", async () => {
    const chrome = installChrome({ tabs: [{ id: 1, url: "https://example.com/article" }] });
    const asked: unknown[] = [];
    chrome.respondInTab(1, (message) => {
      asked.push(message);
      return pageSaid({ pageText: "the body" });
    });

    const tabInBrowser = { id: 1, url: "https://example.com/article" } as chrome.tabs.Tab;
    await readPageMetadata(tabInBrowser);
    await readPageMetadata(tabInBrowser, { includeText: true });

    expect(asked).toEqual([
      { type: "EXTRACT_PAGE_METADATA", includeText: false },
      { type: "EXTRACT_PAGE_METADATA", includeText: true },
    ]);
  });

  it("goes on the draft, cut to the ceiling the store enforces", () => {
    const draft = buildResourceDraft(tab, pageSaid({ pageText: "p".repeat(LIMITS.pageText + 5_000) }));
    expect(draft.pageText).toHaveLength(LIMITS.pageText);
  });

  // An empty string is what a page returns when it was not asked, and it has
  // to arrive as "no page text" rather than as a stored empty row.
  it("is absent on a draft when the page was not asked for it", () => {
    expect(buildResourceDraft(tab, pageSaid()).pageText).toBeUndefined();
    expect(buildResourceDraft(tab, undefined).pageText).toBeUndefined();
  });

  /**
   * The content script cannot import `LIMITS`, so it carries the figure itself.
   * Two caps that disagree would mean a capture silently cut on the way in —
   * or, the other way round, a 20 KB ceiling enforced nowhere.
   */
  it("is capped at the same length in the content script, which cannot import it", () => {
    const script = readFileSync(path.resolve(import.meta.dirname, "../../public/content.js"), "utf8");
    // Matched as "a times b" rather than evaluated: the figure is written the
    // way it is read, and a test that ran the file's arithmetic would be a test
    // that ran whatever that line said.
    const declared = /const PAGE_TEXT_LIMIT = (\d+) \* (\d+);/.exec(script);
    expect(declared, "content.js no longer declares PAGE_TEXT_LIMIT as a product").not.toBeNull();
    expect(Number(declared![1]) * Number(declared![2])).toBe(LIMITS.pageText);
  });
});
