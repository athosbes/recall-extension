export type ResourceType = "page" | "document" | "tool" | "script" | "note" | "documentation";
export type RelationshipType = "related_to" | "alternative_to" | "used_with" | "solves" | "part_of";

/** Where a resource came from, recorded once at capture time. */
export interface CaptureContext {
  title: string;
  url: string;
  domain: string;
  selection?: string;
  savedAt: string;
}

export interface MemoryResource {
  id: string;
  name: string;
  type: ResourceType;
  /** The URL as captured — this is what we open. */
  url?: string;
  /** Canonical form of `url`; the deduplication key. See lib/url.ts. */
  normalizedUrl: string;
  description: string;
  /**
   * Why you kept it, in your own words: "when I next set up a database".
   *
   * The one field in a record that is neither the page's text nor a label —
   * it is the sentence you would have searched for, written down at the moment
   * you still knew it. `lib/retrieval.ts` weights it just under the title and
   * exempts it from the length cap, because nobody stuffs their own cue.
   */
  whenToRemember: string[];
  concepts: string[];
  tags: string[];
  /** Collections this resource belongs to; a resource may be in several. */
  collectionIds: string[];
  notes: string;
  /**
   * False when nobody saw what was written: a one-click save, or the context
   * menu. Everything in such a record except the notes was asserted by the
   * page, so ranking and the subject corpus treat it as a weaker source — see
   * lib/retrieval.ts and lib/relatedness.ts.
   *
   * Absent on everything saved before the distinction existed, and that counts
   * as reviewed. Demoting a library the user already has, to defend against
   * someone else's page, would be the wrong trade.
   */
  reviewed?: boolean;
  source: CaptureContext;
  /**
   * The embedding's metadata, but never the vector.
   *
   * The vector is large, derived, and read by one function; the hash is four
   * bytes and is what `putResource` compares to decide whether the stored
   * vector is still current. Keeping them apart is what lets that decision be
   * made without reading a vector at all — see `lib/memory.ts` on why the
   * large fields live in their own stores.
   */
  embeddingKind?: "deterministic" | "litert";
  /** Hash of the text the embedding was derived from, so we only recompute on change. */
  embeddingInputHash?: string;
  embeddingModel?: string;
  embeddingUpdatedAt?: string;
  createdAt: string;
  updatedAt: string;
  lastViewedAt?: string;
  viewCount?: number;
}

/**
 * A resource with its large fields inline: a screenshot as a base64 data URL
 * and an embedding as an array.
 *
 * This is the shape a resource takes when it has to travel as one value —
 * inside a backup file, in the undo of a delete, or in a capture form where the
 * record and the screenshot are a single decision by the user. Nothing *stores*
 * it this way: a row in the `resources` store is a `MemoryResource`, and the
 * two fields below live in stores of their own, keyed by the same id.
 */
export interface PortableResource extends MemoryResource {
  /** Base64 data URL of a captured screen region. See lib/url.ts. */
  screenshot?: string;
  embedding?: number[];
  /**
   * The page's own readable text as it was at capture time, capped at
   * `LIMITS.pageText`, and absent unless the setting was on.
   *
   * It exists so that a search can find the paragraph someone remembers rather
   * than only the fields a page labels itself with. Everything else follows
   * from what it is: the page wrote every byte of it, so `lib/retrieval.ts`
   * weights it below the notes and discounts it on an unreviewed record; the
   * subject corpus never sees it; and `embeddingInputOf` does not take it,
   * because 20 KB of prose through a 128-bucket hash is noise in every bucket.
   *
   * Absent means "nothing to say", never "delete what is stored" — unlike the
   * screenshot, no form shows this field back to the user, so a save could not
   * be an instruction to remove it.
   */
  pageText?: string;
}

export interface Collection {
  id: string;
  name: string;
  color?: string;
  order: number;
  createdAt: string;
}

export interface ViewHistoryRecord {
  id: string;
  resourceId: string;
  resourceName: string;
  resourceType: ResourceType;
  url?: string;
  query: string;
  viewedAt: string;
}

export interface MemoryRelationship {
  id: string;
  sourceId: string;
  targetId: string;
  type: RelationshipType;
  createdAt: string;
}

/**
 * Backup envelope. Version 2 adds collections and view history; version 1
 * exports (which carried query/feedback/agent-state stores that no longer
 * exist) are still accepted on import.
 *
 * Still version 2 after screenshots and embeddings moved into stores of their
 * own, because the file did not change: a backup has always carried those
 * fields inline on each resource and still does. Bumping it would have cost
 * every older copy of Recall the ability to read a current backup, in exchange
 * for nothing a reader could act on.
 */
export interface MemorySnapshot {
  format: "recall.backup";
  version: 2;
  exportedAt: string;
  resources: PortableResource[];
  collections: Collection[];
  relationships: MemoryRelationship[];
  viewHistory: ViewHistoryRecord[];
}

export interface SearchResult {
  resource: MemoryResource;
  score: number;
  lexicalScore: number;
  semanticScore: number;
  /** Which fields matched, shown to explain the ranking. */
  matchedFields: string[];
}

export type SortOrder = "recent" | "oldest" | "title" | "most-viewed";
