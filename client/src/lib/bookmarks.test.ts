import { describe, expect, it } from "vitest";
import { collectBookmarks, planBookmarkImport, type BookmarkNode } from "./bookmarks";
import { buildCorpus } from "./relatedness";
import { normalizeUrl } from "./url";
import type { Collection, MemoryResource } from "@/types/memory";

/** The shape `chrome.bookmarks.getTree()` returns: one unnamed super-root. */
function tree(...roots: BookmarkNode[]): BookmarkNode[] {
  return [{ children: roots }];
}

function bar(...children: BookmarkNode[]): BookmarkNode {
  return { title: "Bookmarks bar", children };
}

function existing(overrides: Partial<MemoryResource>): MemoryResource {
  const now = new Date().toISOString();
  return {
    id: "res_old",
    name: "Already here",
    type: "page",
    url: "https://example.com/a",
    normalizedUrl: normalizeUrl("https://example.com/a"),
    description: "",
    whenToRemember: [],
    concepts: [],
    tags: [],
    collectionIds: [],
    notes: "",
    source: { title: "", url: "https://example.com/a", domain: "example.com", savedAt: now },
    feedback: { useful: 0, veryUseful: 0, notUseful: 0 },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const plan = (nodes: BookmarkNode[], context: Partial<Parameters<typeof planBookmarkImport>[1]> = {}) =>
  planBookmarkImport(collectBookmarks(nodes), {
    existing: context.existing ?? [],
    collections: context.collections ?? [],
  });

describe("collectBookmarks", () => {
  it("flattens the tree and leaves the folders behind", () => {
    const { bookmarks } = collectBookmarks(
      tree(bar({ title: "A", url: "https://a.example/1" }, { title: "B", url: "https://b.example/2" })),
    );
    expect(bookmarks.map((item) => item.title)).toEqual(["A", "B"]);
  });

  it("does not turn the browser's own containers into folders", () => {
    // "Bookmarks bar" and "Other bookmarks" are not subjects anybody chose.
    const { bookmarks } = collectBookmarks(tree(bar({ title: "A", url: "https://a.example/1" })));
    expect(bookmarks[0].folder).toBeUndefined();
  });

  it("takes the folder the user made", () => {
    const { bookmarks } = collectBookmarks(
      tree(bar({ title: "Rust", children: [{ title: "Tokio", url: "https://tokio.rs" }] })),
    );
    expect(bookmarks[0].folder).toBe("Rust");
  });

  it("flattens a nested folder to its leaf name", () => {
    // The path is a filing system the library replaces; the leaf is the subject.
    const { bookmarks } = collectBookmarks(
      tree(
        bar({
          title: "Rust",
          children: [{ title: "Async", children: [{ title: "Tokio", url: "https://tokio.rs" }] }],
        }),
      ),
    );
    expect(bookmarks[0].folder).toBe("Async");
  });

  it("counts the addresses it will not store", () => {
    const { bookmarks, skipped } = collectBookmarks(
      tree(
        bar(
          { title: "Bookmarklet", url: "javascript:void(0)" },
          { title: "Settings", url: "chrome://settings" },
          { title: "Real", url: "https://real.example/" },
        ),
      ),
    );
    // A user who imported 500 and got 498 is owed the difference.
    expect(bookmarks).toHaveLength(1);
    expect(skipped).toBe(2);
  });

  it("names a bookmark by its address when it has no title", () => {
    const { bookmarks } = collectBookmarks(tree(bar({ url: "https://nameless.example/x" })));
    expect(bookmarks[0].title).toBe("https://nameless.example/x");
  });

  it("keeps the day it was bookmarked", () => {
    const when = Date.UTC(2019, 4, 17);
    const { bookmarks } = collectBookmarks(tree(bar({ url: "https://a.example/1", dateAdded: when })));
    expect(bookmarks[0].createdAt).toBe(new Date(when).toISOString());
  });

  it("falls back to now for a date that cannot be one", () => {
    const { bookmarks } = collectBookmarks(
      tree(
        bar(
          { url: "https://a.example/1", dateAdded: Number.NaN },
          { url: "https://b.example/2", dateAdded: Date.now() + 86_400_000 * 400 },
        ),
      ),
    );
    // A bookmark from the future is a clock that was wrong, not a fact to keep.
    for (const bookmark of bookmarks) {
      expect(new Date(bookmark.createdAt).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    }
  });

  it("survives a tree that is not there", () => {
    expect(collectBookmarks(undefined)).toEqual({ bookmarks: [], skipped: 0 });
  });
});

describe("planBookmarkImport", () => {
  it("imports what is new and counts what the library already has", () => {
    const result = plan(
      tree(
        bar(
          { title: "Same page", url: "https://www.example.com/a/?utm_source=news#top" },
          { title: "New page", url: "https://example.com/b" },
        ),
      ),
      { existing: [existing({})] },
    );

    // Matched the way capture matches: without www., the tracking parameter or
    // the fragment, so an import after months of saving adds no second copies.
    expect(result.duplicates).toBe(1);
    expect(result.resources.map((resource) => resource.name)).toEqual(["New page"]);
  });

  it("brings a bookmark filed in two folders in once", () => {
    const result = plan(
      tree(
        bar(
          { title: "Guides", children: [{ title: "Doc", url: "https://doc.example/x" }] },
          { title: "Later", children: [{ title: "Doc", url: "https://doc.example/x" }] },
        ),
      ),
    );
    expect(result.resources).toHaveLength(1);
    expect(result.duplicates).toBe(1);
  });

  it("makes a collection per folder, and only once", () => {
    const result = plan(
      tree(
        bar({
          title: "Rust",
          children: [
            { title: "One", url: "https://a.example/1" },
            { title: "Two", url: "https://a.example/2" },
          ],
        }),
      ),
    );

    expect(result.collections.map((collection) => collection.name)).toEqual(["Rust"]);
    const [collection] = result.collections;
    for (const resource of result.resources) {
      expect(resource.collectionIds).toEqual([collection.id]);
    }
  });

  it("files into a collection the user already has, whatever its case", () => {
    const mine: Collection = { id: "col_mine", name: "Rust", order: 3, createdAt: "2024-01-01T00:00:00Z" };
    const result = plan(tree(bar({ title: "rust", children: [{ url: "https://a.example/1" }] })), {
      collections: [mine],
    });

    // A second "rust" shelf would split the collection in two.
    expect(result.collections).toEqual([]);
    expect(result.resources[0].collectionIds).toEqual(["col_mine"]);
  });

  it("orders a new collection after the ones already there", () => {
    const mine: Collection = { id: "col_mine", name: "Go", order: 7, createdAt: "2024-01-01T00:00:00Z" };
    const result = plan(tree(bar({ title: "Rust", children: [{ url: "https://a.example/1" }] })), {
      collections: [mine],
    });
    expect(result.collections[0].order).toBe(8);
  });

  it("tags by site and keeps the folder out of the tags", () => {
    const result = plan(tree(bar({ title: "Rust", children: [{ url: "https://tokio.rs/docs" }] })));
    expect(result.resources[0].tags).toEqual(["tokio"]);
  });
});

// The rule the whole subject layer rests on. A bookmark's title is the page's
// own words, so importing a thousand favourites must not rewrite what the
// library thinks the user's subjects are — not until a person has looked.
describe("an import lends no vocabulary", () => {
  it("marks every record unreviewed", () => {
    const result = plan(
      tree(bar({ url: "https://a.example/1" }, { title: "Something", url: "https://b.example/2" })),
    );
    expect(result.resources.every((resource) => resource.reviewed === false)).toBe(true);
  });

  it("adds nothing to the corpus the tag suggestions come from", () => {
    const result = plan(
      tree(
        bar(
          { title: "Invoice template tax deadline", url: "https://seo.example/1" },
          { title: "Invoice template receipt", url: "https://seo.example/2" },
        ),
      ),
    );

    const corpus = buildCorpus(result.resources);
    // Still related and findable — they are pages the user kept — but they
    // carry no document frequency and no content terms of their own.
    expect(corpus.vectors.size).toBe(2);
    expect(corpus.size).toBe(0);
    expect(corpus.contentTerms.size).toBe(0);
    expect(corpus.documentFrequency.size).toBe(0);
  });
});
