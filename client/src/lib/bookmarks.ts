// Turning the favourites somebody already has into a library.
//
// Recall starts empty and competes with a folder tree the user has been adding
// to for years, which is also the reason the subject layer looks thin on day
// one: correlation needs a corpus to correlate. This reads that tree.
//
// Nothing here touches `chrome.bookmarks`. The two steps — collecting what is
// in the tree, and deciding what of it is new — are the part worth testing, and
// the part that has to be right: it writes hundreds of records at once, and the
// user will not read them.

import { clampText, createId, LIMITS } from "@/lib/memory";
import { domainOf, normalizeUrl, safeHttpUrl } from "@/lib/url";
import type { Collection, MemoryResource } from "@/types/memory";

/** As much of `chrome.bookmarks.BookmarkTreeNode` as this reads. */
export interface BookmarkNode {
  title?: string;
  url?: string;
  dateAdded?: number;
  children?: BookmarkNode[];
}

export interface Bookmark {
  url: string;
  title: string;
  /** The folder it sat in, unless that folder is one of the browser's roots. */
  folder?: string;
  createdAt: string;
}

export interface CollectedBookmarks {
  bookmarks: Bookmark[];
  /**
   * Entries whose address Recall will not store: bookmarklets, `chrome://`
   * pages, `place:` queries. Counted rather than dropped in silence, because a
   * user who imported 500 and got 480 is owed the difference.
   */
  skipped: number;
}

/**
 * How deep a folder has to be before its name means anything.
 *
 * `getTree()` hands back one unnamed super-root whose children are the
 * browser's own containers — "Bookmarks bar", "Other bookmarks", "Mobile
 * bookmarks". Those are not subjects anybody chose, so a collection called
 * "Bookmarks bar" is noise; a folder the user made inside one is not.
 */
const NAMED_FOLDER_DEPTH = 2;

/** A `dateAdded` is from the browser, but it is still a number off a record. */
function asCreatedAt(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return new Date().toISOString();
  // A bookmark from the future is a clock that was wrong, not a fact to keep.
  const when = new Date(value);
  if (Number.isNaN(when.getTime()) || when.getTime() > Date.now()) return new Date().toISOString();
  return when.toISOString();
}

/**
 * Flattens the tree into the bookmarks Recall can hold.
 *
 * A nested folder contributes its own name and not its path: "Rust / Async /
 * Tokio" becomes the collection "Tokio", because the leaf is the subject and
 * the path is a filing system the library replaces.
 */
export function collectBookmarks(tree: BookmarkNode[] | undefined): CollectedBookmarks {
  const bookmarks: Bookmark[] = [];
  let skipped = 0;

  const walk = (nodes: BookmarkNode[], depth: number, folder: string | undefined) => {
    for (const node of nodes) {
      if (bookmarks.length >= LIMITS.rows) return;

      if (node.children) {
        const name = typeof node.title === "string" ? node.title.trim() : "";
        walk(node.children, depth + 1, depth >= NAMED_FOLDER_DEPTH && name ? name : undefined);
        continue;
      }

      if (typeof node.url !== "string") continue;
      const url = safeHttpUrl(node.url);
      if (!url) {
        skipped += 1;
        continue;
      }

      const title = typeof node.title === "string" ? node.title.trim() : "";
      bookmarks.push({
        url,
        // A bookmark with no title is one the browser never managed to read a
        // page for; the address is the only name it has.
        title: clampText(title || url, LIMITS.name),
        folder: folder ? clampText(folder, LIMITS.entry) : undefined,
        createdAt: asCreatedAt(node.dateAdded),
      });
    }
  };

  walk(tree ?? [], 0, undefined);
  return { bookmarks, skipped };
}

export interface BookmarkImportPlan {
  /** New records, ready to write. */
  resources: MemoryResource[];
  /** The collections among them that do not exist yet. */
  collections: Collection[];
  /** Already in the library, or repeated inside the tree itself. */
  duplicates: number;
  skipped: number;
}

/**
 * Decides what of a tree is new, and shapes it into records.
 *
 * Dedup is on `normalizedUrl`, which is what capture matches on — so importing
 * after months of saving does not produce a second copy of a page you already
 * keep, and a bookmark filed in two folders arrives once.
 *
 * Every record is `reviewed: false`, and that is not a formality. A bookmark's
 * title is the page's own words, and the rule the rest of Recall follows is
 * that such text does not lend vocabulary to the subject list until a person
 * has looked at it. Importing a thousand favourites must not rewrite what the
 * library thinks the user's subjects are.
 */
export function planBookmarkImport(
  collected: CollectedBookmarks,
  context: { existing: MemoryResource[]; collections: Collection[] },
): BookmarkImportPlan {
  const seen = new Set(
    context.existing.map((resource) => resource.normalizedUrl).filter((key): key is string => Boolean(key)),
  );

  // Matched on a folded name: "rust" and "Rust" are the same shelf, and an
  // import that created a second one would split the collection in two.
  const byName = new Map(
    context.collections.map((collection) => [collection.name.trim().toLowerCase(), collection]),
  );
  const created: Collection[] = [];
  let nextOrder = context.collections.reduce((highest, collection) => Math.max(highest, collection.order), 0);

  const resources: MemoryResource[] = [];
  let duplicates = 0;

  for (const bookmark of collected.bookmarks) {
    const normalizedUrl = normalizeUrl(bookmark.url);
    if (normalizedUrl && seen.has(normalizedUrl)) {
      duplicates += 1;
      continue;
    }
    if (normalizedUrl) seen.add(normalizedUrl);

    let collection: Collection | undefined;
    if (bookmark.folder) {
      const key = bookmark.folder.toLowerCase();
      collection = byName.get(key);
      if (!collection) {
        nextOrder += 1;
        collection = {
          id: createId("col"),
          name: bookmark.folder,
          order: nextOrder,
          createdAt: new Date().toISOString(),
        };
        byName.set(key, collection);
        created.push(collection);
      }
    }

    const domain = domainOf(bookmark.url);
    resources.push({
      id: createId("res"),
      name: bookmark.title,
      type: "page",
      url: bookmark.url,
      normalizedUrl,
      // Empty rather than filled from the title: a description that repeats the
      // name is weight in the ranking table and tells the user nothing.
      description: "",
      whenToRemember: [],
      concepts: [],
      // Derived from the address, like every other capture path. The folder is
      // the collection; it does not also become a tag.
      tags: domain ? [domain.split(".")[0]] : [],
      collectionIds: collection ? [collection.id] : [],
      notes: "",
      reviewed: false,
      source: {
        title: bookmark.title,
        url: bookmark.url,
        domain,
        savedAt: bookmark.createdAt,
      },
      feedback: { useful: 0, veryUseful: 0, notUseful: 0 },
      // The day it was bookmarked, not the day it was imported: how long you
      // have kept something is information, and the library sorts on it.
      createdAt: bookmark.createdAt,
      updatedAt: bookmark.createdAt,
      viewCount: 0,
    });
  }

  return { resources, collections: created, duplicates, skipped: collected.skipped };
}
