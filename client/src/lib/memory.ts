import type {
  Collection,
  MemoryRelationship,
  MemoryResource,
  MemorySnapshot,
  PortableResource,
  RelationshipType,
  ResourceType,
  SortOrder,
  ViewHistoryRecord,
} from "@/types/memory";
import { domainOf, normalizeUrl, safeHttpUrl, safeImageDataUrl } from "@/lib/url";
import { asStoredImage, dataUrlToImage, imageToDataUrl, type StoredImage } from "@/lib/image";
import { notifyMemoryChanged } from "@/lib/events";
import { embedText, embeddingInputOf, embeddingKeyOf } from "@/lib/ai";

const DATABASE_NAME = "recall-memory";
// Bumped whenever stored rows have to be read again rather than merely read
// differently, because the upgrade is the only place that happens: every row
// goes back through migrateResource there.
//
// 4 — validate field types on rows persisted before that validation existed. A
//     row from a restored backup carrying, say, a numeric createdAt would
//     otherwise keep throwing in the UI on every load, and the only way to
//     delete it is a UI that has already crashed.
// 5 — re-derive normalizedUrl. The dedup key now carries the scheme (see
//     lib/url.ts), so keys written before this read as a different page than
//     the same URL does now. Without the re-derivation every page already in
//     the library would be saved a second time the next time it is captured.
// 6 — move screenshots and embeddings off the resource row into stores of
//     their own. Every row has to be read to be rewritten without them, and
//     the images have to be decoded out of base64 into bytes on the way.
// 7 — a `page_text` store. Nothing has to be read again: the field is new and
//     no row has ever carried it. The version still moves, because a store has
//     to exist before anything can write to it and `createObjectStore` is only
//     legal inside an upgrade.
const DATABASE_VERSION = 7;

type StoreName =
  "resources" | "collections" | "relationships" | "view_history" | "screenshots" | "embeddings" | "page_text";

/** A stored vector, in the store that exists so nothing reads it by accident. */
interface StoredEmbedding {
  id: string;
  vector: number[];
}

/** A stored page body. Read by a search and by a backup, and by nothing else. */
interface StoredPageText {
  id: string;
  text: string;
}

/** The four stores one resource occupies, for the code that writes all of them. */
interface ResourceStores {
  resources: IDBObjectStore;
  screenshots: IDBObjectStore;
  embeddings: IDBObjectStore;
  pageText: IDBObjectStore;
}

/**
 * Storage contract for Recall.
 *
 * Everything above this layer talks to the interface rather than to IndexedDB,
 * so an alternative implementation (a synced backend, for instance) can be
 * dropped in without touching the UI.
 */
export interface MemoryRepository {
  listResources(): Promise<MemoryResource[]>;
  getResource(id: string): Promise<MemoryResource | undefined>;
  findByUrl(url: string): Promise<MemoryResource | undefined>;
  /** Writes the row. A screenshot already stored for it is left alone. */
  putResource(resource: MemoryResource): Promise<MemoryResource>;
  /** Writes the row and its screenshot as one decision: no screenshot removes it. */
  putPortableResource(resource: PortableResource): Promise<MemoryResource>;
  /** Writes many new records, and the collections they need, as one change. */
  importResources(batch: ImportBatch): Promise<void>;
  /** Returns everything it removed, so an undo can put all of it back. */
  deleteResource(id: string): Promise<DeletedResource | undefined>;
  restoreResource(deleted: DeletedResource): Promise<void>;

  /** The ids that have one, so the views know which cards to load an image for. */
  listScreenshotIds(): Promise<string[]>;
  getScreenshot(id: string): Promise<StoredImage | undefined>;
  /** The vectors for the resources a search is about to rank, and no others. */
  getEmbeddings(ids: string[]): Promise<Map<string, number[]>>;

  /** Scores every stored page body without handing any of it back. */
  scanPageText(score: (text: string) => number): Promise<Map<string, number>>;
  /** How many records carry the page's text, for the setting that offers to forget it. */
  countPageText(): Promise<number>;
  /** Forgets every stored page body, and says how many there were. */
  clearPageText(): Promise<number>;

  listCollections(): Promise<Collection[]>;
  putCollection(collection: Collection): Promise<void>;
  deleteCollection(id: string): Promise<void>;

  listRelationships(): Promise<MemoryRelationship[]>;
  putRelationship(relationship: MemoryRelationship): Promise<void>;
  deleteRelationship(id: string): Promise<void>;

  listViewHistory(): Promise<ViewHistoryRecord[]>;
  recordResourceView(resourceId: string, query: string): Promise<void>;

  exportSnapshot(): Promise<MemorySnapshot>;
  importSnapshot(snapshot: unknown): Promise<{ added: number; merged: number; rejected: number }>;
}

/**
 * A deleted resource, whole, so that "Undo" means it.
 *
 * Deleting takes the record, its screenshot and every link that pointed at it.
 * Restoring the row alone — which is all the undo used to do — left the links
 * gone for good and, once the screenshot moved out of the row, the image too.
 */
export interface DeletedResource {
  /** Whole: the row, the image, the vector and the page's text. */
  resource: PortableResource;
  relationships: MemoryRelationship[];
}

/**
 * A batch of records to add at once, with any collections they refer to.
 *
 * It exists for the bookmark import, where the alternative was five hundred
 * calls to `putResource`: five hundred transactions, and — worse — five hundred
 * change notifications, each of which has every open view re-read the library.
 * One write, one notification, one re-read.
 */
export interface ImportBatch {
  resources: MemoryResource[];
  collections: Collection[];
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export function createId(prefix: string) {
  const suffix =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `${prefix}_${suffix}`;
}

// --- schema -----------------------------------------------------------------

function createResourceStore(database: IDBDatabase) {
  const store = database.createObjectStore("resources", { keyPath: "id" });
  store.createIndex("by_normalized_url", "normalizedUrl", { unique: false });
  store.createIndex("by_created_at", "createdAt", { unique: false });
  store.createIndex("by_updated_at", "updatedAt", { unique: false });
  store.createIndex("by_type", "type", { unique: false });
  store.createIndex("by_tags", "tags", { unique: false, multiEntry: true });
  store.createIndex("by_collection", "collectionIds", { unique: false, multiEntry: true });
  return store;
}

function createCollectionStore(database: IDBDatabase) {
  const store = database.createObjectStore("collections", { keyPath: "id" });
  store.createIndex("by_order", "order", { unique: false });
  return store;
}

function createRelationshipStore(database: IDBDatabase) {
  return database.createObjectStore("relationships", { keyPath: "id" });
}

function createViewHistoryStore(database: IDBDatabase) {
  const store = database.createObjectStore("view_history", { keyPath: "id" });
  store.createIndex("by_viewed_at", "viewedAt", { unique: false });
  return store;
}

/**
 * The two stores that exist because IndexedDB has no projection.
 *
 * `getAll()` hands back whole records, so there is no way to ask the resources
 * store for everything *except* the screenshot. A library of two thousand
 * records of which a third carry a screenshot is upwards of a hundred megabytes
 * and about a third of a second of deserialization — paid by the popup before
 * it draws its form, and by the dashboard on every load and after every write,
 * to read fields that neither of them was going to look at. Keyed by the
 * resource id, so the row stays the index and these stay out of the way until
 * something actually renders an image or ranks a search.
 */
function createScreenshotStore(database: IDBDatabase) {
  return database.createObjectStore("screenshots", { keyPath: "id" });
}

function createEmbeddingStore(database: IDBDatabase) {
  return database.createObjectStore("embeddings", { keyPath: "id" });
}

/**
 * The third of them, for the same reason and with one difference.
 *
 * A screenshot and a vector are read by key: a card draws one image, a search
 * scores the candidates it already matched. The page body is the opposite — it
 * is read to find out *which* records match at all, so `scanPageText` walks the
 * whole store with a cursor. That is precisely why it cannot live on the row:
 * the walk holds one record's text at a time and returns numbers, where
 * `getAll()` on the resources store would hand every body to every caller that
 * only wanted a list of titles.
 */
function createPageTextStore(database: IDBDatabase) {
  return database.createObjectStore("page_text", { keyPath: "id" });
}

// --- validation -------------------------------------------------------------

const RESOURCE_TYPES = new Set<string>(["page", "document", "tool", "script", "note", "documentation"]);

const RELATIONSHIP_TYPES = new Set<string>([
  "related_to",
  "alternative_to",
  "used_with",
  "solves",
  "part_of",
]);

const EMBEDDING_KINDS = new Set<string>(["deterministic", "litert"]);

/**
 * Ceilings for a record that arrived in a file.
 *
 * No field had a limit before, and `requestPersistence()` asks the browser to
 * exempt this origin from eviction under storage pressure — so one import could
 * fill the profile's quota with data the browser has been told not to reclaim.
 * The numbers are deliberately far above anything a real capture produces: they
 * are here to stop a file built to be enormous, not to discipline a long note.
 *
 * They apply only to rows out of a file. A row out of our own database keeps
 * whatever we previously accepted — see `migrateResource`.
 */
export const LIMITS = {
  /** Identity, so an over-long one is rejected rather than cut: see `asId`. */
  id: 200,
  name: 500,
  description: 5_000,
  notes: 50_000,
  /** One tag, concept or "when to remember" line. */
  entry: 200,
  /** How many of them. */
  entries: 64,
  /** Roughly a 3 MB PNG once base64 is accounted for. */
  screenshot: 4 * 1024 * 1024,
  /**
   * The page's readable text: generous for prose, nothing beside a screenshot.
   *
   * 20 KB is three or four thousand words — longer than almost anything anyone
   * reads in one sitting, and a fiftieth of what one capture's image may cost.
   * Unlike the fields in `migrateResource` this cap binds our own rows too: see
   * `asPageText`. The content script carries the same figure, because it cannot
   * import this one.
   */
  pageText: 20 * 1024,
  /** Rows in a single import. A real library is three orders of magnitude below. */
  rows: 50_000,
} as const;

/**
 * Longest vector we keep, whatever claims to have produced it.
 *
 * The active embedder emits 128 dimensions and a future LiteRT one would emit
 * its own count, so pinning this to a single model's width would quietly
 * discard legitimate vectors later. The cost being defended against is memory:
 * `listResources()` deserialises every embedding on every call, so a
 * ten-million-element array is paid for on each load even though
 * `cosineSimilarity` scores it 0 for the length mismatch.
 */
const MAX_EMBEDDING_LENGTH = 4_096;

/** No ceiling — what rows from our own database get. */
const UNLIMITED = Number.POSITIVE_INFINITY;

const asString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

const asOptionalString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export const clampText = (value: string, max: number): string =>
  value.length > max ? value.slice(0, max) : value;

const asText = (value: unknown, max: number, fallback = ""): string =>
  clampText(asString(value, fallback), max);

/**
 * A key, or nothing.
 *
 * Unlike prose, an identifier cannot be shortened to fit: a truncated id is a
 * *different* id, and in a keyPath store it would either collide with an
 * unrelated row or create one nothing can reach. So an id that breaks the rules
 * takes its row with it.
 */
const asId = (value: unknown, max: number): string | undefined => {
  const id = asOptionalString(value);
  return id && id.length <= max ? id : undefined;
};

const asStringArray = (value: unknown, maxEntries: number, maxLength: number): string[] =>
  Array.isArray(value)
    ? value
        .filter((entry): entry is string => typeof entry === "string")
        .slice(0, maxEntries)
        .map((entry) => clampText(entry, maxLength))
    : [];

const asCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

/**
 * A finite number, because `listCollections` sorts on `a.order - b.order`.
 * A non-numeric `order` makes that return NaN, and a comparator that returns
 * NaN does not merely mis-order the list — it is inconsistent, so the result
 * depends on the engine's sort implementation.
 */
const asOrder = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * A colour we are willing to put in a stylesheet, or nothing.
 *
 * Nothing renders `collection.color` today, which is exactly why it is worth
 * constraining now: it is stored as a free string, and the obvious way to use
 * it later is to drop it into a `style` attribute, at which point an imported
 * value like `red;background:url(https://evil.example/x)` becomes a live
 * injection. A hex code or a plain keyword covers every colour the picker can
 * produce.
 */
const asColor = (value: unknown): string | undefined => {
  const color = asOptionalString(value);
  if (!color) return undefined;
  return /^#[0-9a-fA-F]{3,8}$/.test(color) || /^[a-zA-Z]{3,20}$/.test(color) ? color : undefined;
};

/**
 * An ISO timestamp, and never one in the future.
 *
 * Import resolves a collision by keeping whichever record carries the later
 * `updatedAt`, so a timestamp here is not merely descriptive — it decides which
 * version of a page survives. A file claiming the year 9999 would win every one
 * of those comparisons, so a date ahead of now is not honoured.
 */
function asTimestamp(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed) || parsed > Date.now()) return fallback;
  return value;
}

/**
 * A vector only if it is the right length and every element is a real number.
 *
 * Dropping one is not data loss, which is why this applies to our own stored
 * rows too: an embedding is derived from the record's own text, so `putResource`
 * recomputes a missing one on the next write. That makes it the one field we can
 * discard on sight, and the one worth discarding — it is the only field that can
 * be arbitrarily large without looking like anything.
 */
function asEmbedding(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_EMBEDDING_LENGTH) return undefined;
  const ok = value.every((entry) => typeof entry === "number" && Number.isFinite(entry));
  return ok ? (value as number[]) : undefined;
}

/**
 * The page's text, cut to the ceiling whatever it arrived in.
 *
 * The one field that is capped on the way out of our own database as well as on
 * the way in from a file, and the reason is the same one that lets a screenshot
 * be dropped on sight: nobody typed this. It is the page's own words, re-read
 * by capturing the page again, so shortening it is not the data loss a
 * migration must never be — while a 50 MB "page body" in a crafted backup is
 * exactly the shape of problem the ceilings exist for.
 */
function asPageText(value: unknown): string | undefined {
  const raw = asOptionalString(value);
  return raw ? clampText(raw, LIMITS.pageText) : undefined;
}

/** A base64 image we could have produced, or nothing. See `safeImageDataUrl`. */
function asScreenshot(value: unknown): string | undefined {
  const raw = asOptionalString(value);
  // Length first: the pattern is linear, but there is no reason to run it over
  // megabytes that the ceiling has already disqualified.
  if (!raw || raw.length > LIMITS.screenshot) return undefined;
  return safeImageDataUrl(raw);
}

/**
 * Brings a record up to the current shape, treating every field as hostile.
 * Exported for tests.
 *
 * This runs on two kinds of row: ones this extension wrote in an older version,
 * and ones that arrived in a restored backup — a file whose every byte is
 * whatever its author chose. Filling in *missing* fields is enough for the
 * first kind and not for the second: a field that is present but of the wrong
 * type passes straight through to the UI and throws there instead, and because
 * the row has been persisted by then, it throws again on every later load. So
 * each field is checked rather than defaulted, and a row with no usable id is
 * dropped.
 *
 * They differ on one axis only, `stored`:
 *
 * - **Types are checked either way.** A row already in the database may hold a
 *   numeric `createdAt` that an earlier version of this function waved through,
 *   and repairing it on upgrade is the only way back for a library that the UI
 *   has started crashing on.
 * - **Nothing is discarded or shortened for a row we already stored.** Someone
 *   may have bookmarked a local PDF or written a very long note, and a
 *   migration that silently empties or truncates a field it does not like is
 *   data loss — the one thing a migration must never be. Rows out of a file get
 *   the scheme allow-list and the length ceilings; our own rows do not need them,
 *   because both sinks that navigate check the scheme for themselves and nothing
 *   we wrote is oversized.
 *
 * The two large fields are not its business. A row in the store has neither —
 * they live in stores of their own — so they are read by
 * `migratePortableResource` below, which is what the import boundary and the
 * upgrade transaction use. Both are still constrained in both directions when
 * they are read: an embedding is derived and recomputed on the next write, and
 * a screenshot can only ever have been produced by `cropDataUrl`. Neither can
 * lose anything a user typed, so both can be dropped on sight — which is what
 * repairs a row that was poisoned before this validator existed.
 */
export function migrateResource(
  raw: unknown,
  { stored = false }: { stored?: boolean } = {},
): MemoryResource | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;

  // Our own rows keep their ids whatever length they are; dropping one would be
  // losing the record.
  const id = asId(row.id, stored ? UNLIMITED : LIMITS.id);
  if (!id) return undefined;

  const source = (row.source ?? {}) as Record<string, unknown>;
  const now = new Date().toISOString();
  const cap = (limit: number) => (stored ? UNLIMITED : limit);

  // A URL out of a backup is dropped unless it is one we would navigate to:
  // that field is the extension's only navigation sink, and the file it came
  // from chose every byte of it.
  const rawUrl = asString(row.url) || asString(source.url);
  const url = stored ? rawUrl || undefined : safeHttpUrl(rawUrl);
  const name = asText(row.name, cap(LIMITS.name), "Untitled") || "Untitled";
  const createdAt = asTimestamp(row.createdAt, now);

  return {
    id,
    name,
    type: RESOURCE_TYPES.has(asString(row.type)) ? (row.type as ResourceType) : "page",
    url,
    // Derived, never taken from the row. This is the deduplication key, so a
    // record that supplies one unrelated to its own URL could aim a merge at
    // any entry in the library.
    normalizedUrl: normalizeUrl(url),
    description: asText(row.description, cap(LIMITS.description)),
    whenToRemember: asStringArray(row.whenToRemember, cap(LIMITS.entries), cap(LIMITS.entry)),
    concepts: asStringArray(row.concepts, cap(LIMITS.entries), cap(LIMITS.entry)),
    tags: asStringArray(row.tags, cap(LIMITS.entries), cap(LIMITS.entry)),
    collectionIds: asStringArray(row.collectionIds, cap(LIMITS.entries), cap(LIMITS.id)),
    notes: asText(row.notes, cap(LIMITS.notes)),
    // A ranking hint, not a boundary: a backup that lies about this is a
    // backup that wrote every other field too, so there is nothing here to
    // defend. It exists for the capture paths, which do know.
    reviewed: typeof row.reviewed === "boolean" ? row.reviewed : undefined,
    // Records captured through the popup's fallback paths had no source at all,
    // which used to crash the dashboard on render.
    source: {
      title: asText(source.title, cap(LIMITS.name)) || name,
      url: url ?? "",
      domain: asText(source.domain, cap(LIMITS.name)) || domainOf(url),
      selection:
        typeof source.selection === "string" ? asText(source.selection, cap(LIMITS.description)) : undefined,
      savedAt: asTimestamp(source.savedAt, createdAt),
    },
    embeddingKind: EMBEDDING_KINDS.has(asString(row.embeddingKind))
      ? (row.embeddingKind as MemoryResource["embeddingKind"])
      : undefined,
    embeddingInputHash: asOptionalString(row.embeddingInputHash),
    embeddingModel: asOptionalString(row.embeddingModel),
    embeddingUpdatedAt: asOptionalString(row.embeddingUpdatedAt),
    createdAt,
    updatedAt: asTimestamp(row.updatedAt, createdAt),
    lastViewedAt: asOptionalString(row.lastViewedAt),
    viewCount: asCount(row.viewCount),
  };
}

/**
 * A record with its large fields, validated the same way the row is.
 *
 * This is the shape that arrives in a backup file and the shape that version 5
 * and earlier stored on the row itself, which is why the upgrade reads records
 * through here: it is the one function that still looks for `screenshot`,
 * `embedding` and `pageText` on an incoming object.
 */
export function migratePortableResource(
  raw: unknown,
  options: { stored?: boolean } = {},
): PortableResource | undefined {
  const resource = migrateResource(raw, options);
  if (!resource) return undefined;

  const row = raw as Record<string, unknown>;
  return {
    ...resource,
    screenshot: asScreenshot(row.screenshot),
    embedding: asEmbedding(row.embedding),
    pageText: asPageText(row.pageText),
  };
}

/**
 * Pulls a portable record apart into the row and the three stores beside it.
 *
 * One function because there are four places that do this — the upgrade, the
 * capture form's write, the undo of a delete and a restore from a file — and
 * each of them used to destructure the fields by name. TypeScript does not
 * object to an extra property on an object literal assigned to `MemoryResource`
 * through a spread, so a field forgotten in one of those four would be written
 * onto the row and loaded by every `listResources()` call, which is the whole
 * weight this split exists to remove. Adding a large field now means changing
 * this signature, and the compiler finds the rest.
 */
function splitPortable(portable: PortableResource): {
  resource: MemoryResource;
  screenshot?: string;
  embedding?: number[];
  pageText?: string;
} {
  const { screenshot, embedding, pageText, ...resource } = portable;
  return { resource, screenshot, embedding, pageText };
}

/**
 * The other three stores, validated at the import boundary.
 *
 * `resources` had a validator because a bad row there crashes the dashboard.
 * These rows cannot crash anything, which is why they had no validation at all
 * — and that was the wrong conclusion to draw: array-ness was the entire check,
 * so a file's rows went to `put()` as they were. They are keyed by `id`, so a
 * crafted file does not add junk alongside your own organisation, it *replaces*
 * it: renaming your collections, or inventing relationships that `relatedTo`
 * then ranks above every computed suggestion and the card labels as a link you
 * made by hand.
 *
 * Unlike `resources` these are not re-validated on upgrade, because there is no
 * crash to recover from and a row already written is shape-valid as far as the
 * UI is concerned. What a previous unvalidated import wrote stays written; what
 * this function does is stop the next one.
 */
function asCollection(value: unknown): Collection | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const id = asId(row.id, LIMITS.id);
  if (!id) return undefined;
  const now = new Date().toISOString();
  return {
    id,
    name: asText(row.name, LIMITS.name, "Untitled") || "Untitled",
    color: asColor(row.color),
    order: asOrder(row.order),
    createdAt: asTimestamp(row.createdAt, now),
  };
}

function asRelationship(value: unknown): MemoryRelationship | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const id = asId(row.id, LIMITS.id);
  const sourceId = asId(row.sourceId, LIMITS.id);
  const targetId = asId(row.targetId, LIMITS.id);
  // A link needs both ends, and a resource is not related to itself.
  if (!id || !sourceId || !targetId || sourceId === targetId) return undefined;
  return {
    id,
    sourceId,
    targetId,
    type: RELATIONSHIP_TYPES.has(asString(row.type)) ? (row.type as RelationshipType) : "related_to",
    createdAt: asTimestamp(row.createdAt, new Date().toISOString()),
  };
}

function asViewHistory(value: unknown): ViewHistoryRecord | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const id = asId(row.id, LIMITS.id);
  const resourceId = asId(row.resourceId, LIMITS.id);
  if (!id || !resourceId) return undefined;
  return {
    id,
    resourceId,
    resourceName: asText(row.resourceName, LIMITS.name),
    resourceType: RESOURCE_TYPES.has(asString(row.resourceType))
      ? (row.resourceType as ResourceType)
      : "page",
    // History is a list of things you opened, so its URLs are a navigation sink
    // in waiting even though nothing renders them as links yet.
    url: safeHttpUrl(asOptionalString(row.url)),
    query: asText(row.query, LIMITS.entry),
    viewedAt: asTimestamp(row.viewedAt, new Date().toISOString()),
  };
}

/**
 * Rebuilds a store that was created without a keyPath (schema versions 1 and 2
 * used out-of-line keys and had no indexes, so every read was a full scan).
 *
 * The buffered rows are re-inserted inside the same versionchange transaction:
 * the request callback still runs within it, which is what makes
 * delete-then-recreate under the same name safe.
 */
function rebuildStore(
  database: IDBDatabase,
  transaction: IDBTransaction,
  name: StoreName,
  create: (database: IDBDatabase) => IDBObjectStore,
  /** Where a buffered row goes. The caller decides, because a resource goes to three stores. */
  write: (row: unknown, store: IDBObjectStore) => void,
) {
  if (!database.objectStoreNames.contains(name)) {
    create(database);
    return;
  }

  const existing = transaction.objectStore(name);
  if (existing.keyPath) return; // already migrated

  const request = existing.getAll();
  request.onsuccess = () => {
    const rows = (request.result ?? []) as unknown[];
    database.deleteObjectStore(name);
    const store = create(database);
    for (const row of rows) write(row, store);
  };
}

/**
 * Writes one record across the three stores it occupies, and says whether it
 * survived validation.
 *
 * The only place that knows the split, because both paths into the upgrade
 * transaction need it: `rebuildStore` re-inserting the rows of a store that had
 * no keyPath, and `revalidateResources` rewriting rows that already had one. A
 * record reaching here was written by some older version of this extension, so
 * the large fields are read off it before it is stored without them.
 *
 * A screenshot that will not decode is dropped and its record kept. It is the
 * one field that can go without losing anything a person made, and an upgrade
 * that aborted over a single bad image would leave a library nobody can open.
 */
function writeResourceRecord(stores: ResourceStores, raw: unknown): boolean {
  const portable = migratePortableResource(raw, { stored: true });
  if (!portable) return false;

  const { resource, screenshot, embedding, pageText } = splitPortable(portable);
  stores.resources.put(resource);

  const image = screenshot ? dataUrlToImage(screenshot) : undefined;
  if (image) stores.screenshots.put({ id: resource.id, ...image });
  if (embedding?.length) stores.embeddings.put({ id: resource.id, vector: embedding });
  // No version ever wrote this on the row, so in practice there is nothing to
  // move. It is here so that the split is stated once rather than per store.
  if (pageText) stores.pageText.put({ id: resource.id, text: pageText } satisfies StoredPageText);

  return true;
}

/**
 * Re-validates every resource already in the store, dropping any row that
 * cannot be salvaged.
 *
 * Only for a store that already has its keyPath: when it does not,
 * `rebuildStore` above is recreating it in this same transaction and runs every
 * row through `migrateResource` on the way, so touching the store here as well
 * would mean racing its callback for a store that is about to be deleted.
 */
function revalidateResources(database: IDBDatabase, transaction: IDBTransaction) {
  if (!database.objectStoreNames.contains("resources")) return;

  const store = transaction.objectStore("resources");
  if (!store.keyPath) return;

  const stores: ResourceStores = {
    resources: store,
    screenshots: transaction.objectStore("screenshots"),
    embeddings: transaction.objectStore("embeddings"),
    pageText: transaction.objectStore("page_text"),
  };

  const request = store.getAll();
  request.onsuccess = () => {
    for (const row of (request.result ?? []) as unknown[]) {
      // Also what moves a version 5 row's screenshot and embedding into their
      // own stores. On a database that has already been through version 6
      // there is nothing on the row to move, and this is the re-validation it
      // always was.
      if (writeResourceRecord(stores, row)) continue;
      const id = (row as { id?: unknown })?.id;
      if (typeof id === "string" && id) store.delete(id);
    }
  };
}

export class IndexedDbRepository implements MemoryRepository {
  private databasePromise?: Promise<IDBDatabase>;

  private persistenceAsked = false;

  /**
   * Asks the browser not to evict this origin's data under storage pressure.
   *
   * Called on the first write of a session rather than on every popup open and
   * dashboard load. Two reasons. Asking before the user has saved anything buys
   * nothing — there is no data to protect, and on a fresh install it is a
   * permission prompt for a feature nobody has used yet. And exemption from
   * eviction is exactly what makes an oversized import a profile-wide problem
   * rather than a local one: data the browser has been told it may not reclaim.
   * Earning that by having written something is a fair trade; being granted it
   * for opening a window is not.
   */
  async requestPersistence() {
    if (this.persistenceAsked) return false;
    this.persistenceAsked = true;
    if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
    try {
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }

  private database() {
    if (!this.databasePromise) {
      this.databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

        request.onupgradeneeded = () => {
          const database = request.result;
          const transaction = request.transaction!;

          // First, because everything below writes into them.
          if (!database.objectStoreNames.contains("screenshots")) createScreenshotStore(database);
          if (!database.objectStoreNames.contains("embeddings")) createEmbeddingStore(database);
          if (!database.objectStoreNames.contains("page_text")) createPageTextStore(database);

          rebuildStore(database, transaction, "resources", createResourceStore, (row, store) => {
            writeResourceRecord(
              {
                resources: store,
                screenshots: transaction.objectStore("screenshots"),
                embeddings: transaction.objectStore("embeddings"),
                pageText: transaction.objectStore("page_text"),
              },
              row,
            );
          });
          rebuildStore(database, transaction, "collections", createCollectionStore, (row, store) =>
            store.put(row),
          );
          rebuildStore(database, transaction, "relationships", createRelationshipStore, (row, store) =>
            store.put(row),
          );
          rebuildStore(database, transaction, "view_history", createViewHistoryStore, (row, store) =>
            store.put(row),
          );

          revalidateResources(database, transaction);

          // Stores for features that were never built, plus "settings", which
          // chrome.storage.local supersedes. Dropping them keeps the schema
          // honest; nothing above this file ever read them.
          for (const dead of ["queries", "feedback", "agent_state", "model_files", "settings"]) {
            if (database.objectStoreNames.contains(dead)) database.deleteObjectStore(dead);
          }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("Unable to open Recall memory"));
        request.onblocked = () =>
          reject(new Error("Recall is open in another tab running an older version. Close it and retry."));
      });
    }
    return this.databasePromise;
  }

  private async getAll<T>(store: StoreName): Promise<T[]> {
    const database = await this.database();
    const transaction = database.transaction(store, "readonly");
    return (await requestToPromise(transaction.objectStore(store).getAll())) as T[];
  }

  private async get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
    const database = await this.database();
    const transaction = database.transaction(store, "readonly");
    return (await requestToPromise(transaction.objectStore(store).get(key))) as T | undefined;
  }

  private async put<T>(store: StoreName, value: T): Promise<void> {
    const database = await this.database();
    const transaction = database.transaction(store, "readwrite");
    transaction.objectStore(store).put(value);
    await transactionDone(transaction);
  }

  private async remove(store: StoreName, key: IDBValidKey): Promise<void> {
    const database = await this.database();
    const transaction = database.transaction(store, "readwrite");
    transaction.objectStore(store).delete(key);
    await transactionDone(transaction);
  }

  // --- resources ------------------------------------------------------------

  listResources() {
    return this.getAll<MemoryResource>("resources");
  }

  getResource(id: string) {
    return this.get<MemoryResource>("resources", id);
  }

  /** Looks a page up by its canonical URL. This is what powers dedup. */
  async findByUrl(url: string): Promise<MemoryResource | undefined> {
    const normalized = normalizeUrl(url);
    if (!normalized) return undefined;
    const database = await this.database();
    const transaction = database.transaction("resources", "readonly");
    const index = transaction.objectStore("resources").index("by_normalized_url");
    return (await requestToPromise(index.get(normalized))) as MemoryResource | undefined;
  }

  /**
   * Writes a resource, keeping derived fields in step: the canonical URL, the
   * updated timestamp, and the embedding — which is computed here, once, rather
   * than being re-derived for every resource on every keystroke at search time.
   */
  async putResource(resource: MemoryResource): Promise<MemoryResource> {
    const stored = await this.writeResource(resource);
    notifyMemoryChanged();
    return stored;
  }

  /**
   * The row and its screenshot as one write.
   *
   * The capture form is the one place where the two are a single decision: the
   * user sees both and presses Save once, so a form with no image showing is
   * an instruction to remove the one that was there. Everywhere else writes
   * the row with `putResource` and leaves the image alone — a view holding a
   * row it got from `listResources` has no screenshot to write back, and must
   * not be able to delete one by saving a change of name.
   */
  async putPortableResource(resource: PortableResource): Promise<MemoryResource> {
    // The vector is dropped rather than passed through: it is derived and
    // `writeResource` owns it, so one riding along on the row would put back
    // exactly the weight this split took off.
    const { resource: row, screenshot, pageText } = splitPortable(resource);
    const stored = await this.writeResource(row);

    const image = screenshot ? dataUrlToImage(screenshot) : undefined;
    if (image) await this.put("screenshots", { id: stored.id, ...image });
    else await this.remove("screenshots", stored.id);

    // And the page's text does *not* follow that rule, which is the one
    // asymmetry in this method. The form shows the screenshot, so a form with
    // no image showing is an instruction to remove the one that was there; it
    // does not show the body of the page, so an absent `pageText` carries no
    // instruction at all. Treating it like the image would mean every edit of a
    // record's name quietly forgot the text — and the setting in Settings is
    // where forgetting it is offered on purpose.
    if (pageText) await this.put("page_text", { id: stored.id, text: pageText } satisfies StoredPageText);

    notifyMemoryChanged();
    return stored;
  }

  /**
   * The row and its vector, in one transaction and without broadcasting.
   *
   * Private because every caller above it has to decide what happens to the
   * screenshot, and a write that silently left that question unanswered is the
   * one way this split can lose data.
   */
  private async writeResource(resource: MemoryResource): Promise<MemoryResource> {
    const { stored, vector } = await this.prepareResource(resource);

    const database = await this.database();
    const transaction = database.transaction(["resources", "embeddings"], "readwrite");
    transaction.objectStore("resources").put(stored);
    if (vector) {
      transaction.objectStore("embeddings").put({ id: stored.id, vector } satisfies StoredEmbedding);
    }
    await transactionDone(transaction);

    // The first thing saved is what makes eviction protection worth asking for.
    void this.requestPersistence();
    return stored;
  }

  /**
   * Everything a row needs before it can be written, and nothing that writes.
   *
   * Separate from `writeResource` because a batch has to do all of this for
   * every row *before* it opens its transaction: an IndexedDB transaction ends
   * the moment it waits on anything that is not one of its own requests, so
   * embedding inside the write loop would abort the write.
   */
  private async prepareResource(
    resource: MemoryResource,
  ): Promise<{ stored: MemoryResource; vector?: number[] }> {
    // Derived from the URL, not taken from the record. A resource reaching here
    // may have been read out of the store before an upgrade re-keyed it, or
    // handed over by a caller that built it by hand; in both cases the URL is
    // the fact and the key is a function of it. The stored value is the
    // fallback only for a row whose URL is one normalizeUrl will not key
    // (a note with no URL, or a file:// path preserved from an old backup).
    const normalizedUrl = normalizeUrl(resource.url) || resource.normalizedUrl;
    const embeddingInput = embeddingInputOf(resource);
    const embeddingInputHash = embeddingKeyOf(embeddingInput);

    let { embeddingKind, embeddingModel, embeddingUpdatedAt } = resource;

    // Whether the stored vector is still current, answered without reading a
    // vector: the hash of the text it came from is on the row, and the second
    // question — is there one at all — is a key count rather than a value. That
    // count is what stops a record restored from a file that carried a hash but
    // no vector from never being given one.
    const current =
      resource.embeddingInputHash === embeddingInputHash ? await this.countKey("embeddings", resource.id) : 0;

    let vector: number[] | undefined;
    if (!current) {
      vector = await embedText(embeddingInput);
      embeddingKind = "deterministic";
      embeddingModel = "deterministic-v1";
      embeddingUpdatedAt = new Date().toISOString();
    }

    const stored: MemoryResource = {
      ...resource,
      normalizedUrl,
      embeddingKind,
      embeddingModel,
      embeddingUpdatedAt,
      embeddingInputHash,
      updatedAt: new Date().toISOString(),
    };

    return { stored, vector };
  }

  /**
   * Adds a batch of records in one transaction.
   *
   * Only ever used for records that are new: it writes what it is given, with
   * no merge and no dedup, because deciding what is already in the library is
   * the caller's job and the caller — see `lib/bookmarks.ts` — has to report
   * that count to the user anyway.
   */
  async importResources({ resources, collections }: ImportBatch): Promise<void> {
    const prepared = await Promise.all(resources.map((resource) => this.prepareResource(resource)));

    const database = await this.database();
    const transaction = database.transaction(["resources", "collections", "embeddings"], "readwrite");
    for (const collection of collections) transaction.objectStore("collections").put(collection);
    for (const { stored, vector } of prepared) {
      transaction.objectStore("resources").put(stored);
      if (vector) {
        transaction.objectStore("embeddings").put({ id: stored.id, vector } satisfies StoredEmbedding);
      }
    }
    await transactionDone(transaction);

    void this.requestPersistence();
    notifyMemoryChanged();
  }

  async deleteResource(id: string): Promise<DeletedResource | undefined> {
    // Read whole before it goes, so the undo has something to put back.
    const resource = await this.getPortableResource(id);

    const database = await this.database();
    const transaction = database.transaction(
      ["resources", "relationships", "screenshots", "embeddings", "page_text"],
      "readwrite",
    );
    transaction.objectStore("resources").delete(id);
    transaction.objectStore("screenshots").delete(id);
    transaction.objectStore("embeddings").delete(id);
    // Deleting a record deletes the page's text with it. A row keyed by an id
    // nothing points at is not merely waste: it is a page's body that no view
    // can show you and no delete can reach.
    transaction.objectStore("page_text").delete(id);

    const all = (await requestToPromise(
      transaction.objectStore("relationships").getAll(),
    )) as MemoryRelationship[];
    const relationships = all.filter((item) => item.sourceId === id || item.targetId === id);
    for (const item of relationships) transaction.objectStore("relationships").delete(item.id);

    await transactionDone(transaction);
    notifyMemoryChanged();
    return resource ? { resource, relationships } : undefined;
  }

  /** Puts back everything `deleteResource` took, links and image included. */
  async restoreResource({ resource, relationships }: DeletedResource): Promise<void> {
    const { resource: row, screenshot, embedding, pageText } = splitPortable(resource);

    const database = await this.database();
    const transaction = database.transaction(
      ["resources", "relationships", "screenshots", "embeddings", "page_text"],
      "readwrite",
    );
    transaction.objectStore("resources").put(row);

    const image = screenshot ? dataUrlToImage(screenshot) : undefined;
    if (image) transaction.objectStore("screenshots").put({ id: row.id, ...image });
    if (embedding?.length) {
      transaction.objectStore("embeddings").put({ id: row.id, vector: embedding } satisfies StoredEmbedding);
    }
    if (pageText) {
      transaction.objectStore("page_text").put({ id: row.id, text: pageText } satisfies StoredPageText);
    }
    for (const relationship of relationships) {
      transaction.objectStore("relationships").put(relationship);
    }

    await transactionDone(transaction);
    notifyMemoryChanged();
  }

  /** A resource with its large fields inline: for a backup, or for an undo. */
  private async getPortableResource(id: string): Promise<PortableResource | undefined> {
    const resource = await this.getResource(id);
    if (!resource) return undefined;

    const [image, embedding, pageText] = await Promise.all([
      this.getScreenshot(id),
      this.get<StoredEmbedding>("embeddings", id),
      this.get<StoredPageText>("page_text", id),
    ]);

    return {
      ...resource,
      screenshot: image ? imageToDataUrl(image) : undefined,
      embedding: asEmbedding(embedding?.vector),
      pageText: asPageText(pageText?.text),
    };
  }

  private async countKey(store: StoreName, key: IDBValidKey): Promise<number> {
    const database = await this.database();
    const transaction = database.transaction(store, "readonly");
    return requestToPromise(transaction.objectStore(store).count(key));
  }

  // --- screenshots and vectors ----------------------------------------------

  /**
   * Which resources have a screenshot, as keys alone.
   *
   * `getAllKeys` reads no values, so this stays a few kilobytes on a library
   * whose images are hundreds of megabytes — which is the whole point of the
   * split. The views use it to decide which cards should load an image at all.
   */
  async listScreenshotIds(): Promise<string[]> {
    const database = await this.database();
    const transaction = database.transaction("screenshots", "readonly");
    return (await requestToPromise(transaction.objectStore("screenshots").getAllKeys())) as string[];
  }

  async getScreenshot(id: string): Promise<StoredImage | undefined> {
    return asStoredImage(await this.get<unknown>("screenshots", id));
  }

  /**
   * The vectors for the resources named, and no others.
   *
   * Search asks for the candidates it has already matched on words, which is
   * what keeps a keystroke off every vector in the library.
   */
  async getEmbeddings(ids: string[]): Promise<Map<string, number[]>> {
    const found = new Map<string, number[]>();
    if (!ids.length) return found;

    const database = await this.database();
    const transaction = database.transaction("embeddings", "readonly");
    const store = transaction.objectStore("embeddings");

    const rows = await Promise.all(
      ids.map((id) => requestToPromise(store.get(id)) as Promise<StoredEmbedding | undefined>),
    );
    for (const row of rows) {
      const vector = asEmbedding(row?.vector);
      if (row && vector) found.set(row.id, vector);
    }
    return found;
  }

  // --- the page's own text --------------------------------------------------

  /**
   * Walks every stored page body and keeps only what the scorer says.
   *
   * The shape is unusual on purpose. A search cannot ask for "the text of the
   * records that matched", because the body is where the match it has not found
   * yet would be — the point of the field is to find a page by a paragraph none
   * of its labels mention. So the ranking rule comes in as a function, each
   * body is handed to it inside the cursor's own callback, and what comes back
   * is a number per id. No caller ever holds a page's text, and this holds one
   * record's at a time: the peak is one body, not the library.
   *
   * A score of zero is not recorded, so a query that matches nothing allocates
   * nothing.
   */
  async scanPageText(score: (text: string) => number): Promise<Map<string, number>> {
    const matches = new Map<string, number>();
    const database = await this.database();
    const transaction = database.transaction("page_text", "readonly");
    const request = transaction.objectStore("page_text").openCursor();

    await new Promise<void>((resolve, reject) => {
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve();
          return;
        }
        const row = cursor.value as StoredPageText | undefined;
        if (row && typeof row.id === "string" && typeof row.text === "string") {
          const value = score(row.text);
          if (value > 0) matches.set(row.id, value);
        }
        cursor.continue();
      };
      request.onerror = () => reject(request.error ?? new Error("Unable to read the stored page text"));
    });

    return matches;
  }

  /** A key count: it reads no text, so the settings page can show it on load. */
  async countPageText(): Promise<number> {
    const database = await this.database();
    const transaction = database.transaction("page_text", "readonly");
    return requestToPromise(transaction.objectStore("page_text").count());
  }

  /**
   * Empties the store, and says how much was in it.
   *
   * The companion to the switch: an opt-in that cannot be undone is not one.
   * Turning the setting off stops the next capture from reading a page, and
   * this is what deals with the pages already read — a separate, deliberate act
   * rather than a side effect of a toggle, because a switch that silently
   * deleted part of the library would be its own surprise.
   *
   * No `notifyMemoryChanged()`: nothing on screen renders this text, so there
   * is no view to re-read, and the one place that shows the count is the caller.
   */
  async clearPageText(): Promise<number> {
    const database = await this.database();
    const transaction = database.transaction("page_text", "readwrite");
    const store = transaction.objectStore("page_text");
    const removed = await requestToPromise(store.count());
    store.clear();
    await transactionDone(transaction);
    return removed;
  }

  // --- collections ----------------------------------------------------------

  async listCollections() {
    const rows = await this.getAll<Collection>("collections");
    return rows.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  }

  async putCollection(collection: Collection) {
    await this.put("collections", collection);
    notifyMemoryChanged();
  }

  /** Removes the collection and detaches it from every resource that used it. */
  async deleteCollection(id: string) {
    const database = await this.database();
    const transaction = database.transaction(["collections", "resources"], "readwrite");
    transaction.objectStore("collections").delete(id);
    const resourceStore = transaction.objectStore("resources");
    const members = (await requestToPromise(
      resourceStore.index("by_collection").getAll(id),
    )) as MemoryResource[];
    for (const member of members) {
      resourceStore.put({ ...member, collectionIds: member.collectionIds.filter((entry) => entry !== id) });
    }
    await transactionDone(transaction);
    notifyMemoryChanged();
  }

  // --- relationships --------------------------------------------------------

  listRelationships() {
    return this.getAll<MemoryRelationship>("relationships");
  }

  async putRelationship(relationship: MemoryRelationship) {
    await this.put("relationships", relationship);
    notifyMemoryChanged();
  }

  deleteRelationship(id: string) {
    return this.remove("relationships", id);
  }

  // --- history and settings -------------------------------------------------

  async listViewHistory(): Promise<ViewHistoryRecord[]> {
    const rows = await this.getAll<ViewHistoryRecord>("view_history");
    return rows.sort((a, b) => new Date(b.viewedAt).getTime() - new Date(a.viewedAt).getTime());
  }

  async recordResourceView(resourceId: string, query: string): Promise<void> {
    const resource = await this.getResource(resourceId);
    if (!resource) return;

    const now = new Date().toISOString();
    await this.put("resources", {
      ...resource,
      lastViewedAt: now,
      viewCount: (resource.viewCount ?? 0) + 1,
    });
    await this.put("view_history", {
      id: createId("view"),
      resourceId: resource.id,
      resourceName: resource.name,
      resourceType: resource.type,
      url: resource.url,
      query: query || "",
      viewedAt: now,
    } satisfies ViewHistoryRecord);
    notifyMemoryChanged();
  }

  // --- backup ---------------------------------------------------------------

  async exportSnapshot(): Promise<MemorySnapshot> {
    const [resources, collections, relationships, viewHistory, screenshots, embeddings, pageTexts] =
      await Promise.all([
        this.listResources(),
        this.listCollections(),
        this.listRelationships(),
        this.listViewHistory(),
        // The one read that loads every image on purpose: a backup file has to
        // contain them. Exporting is an explicit act with a visible cost, which
        // is where the weight of these fields belongs — rather than on the
        // popup, which paid it on every open before they moved out of the row.
        this.getAll<unknown>("screenshots"),
        this.getAll<StoredEmbedding>("embeddings"),
        this.getAll<StoredPageText>("page_text"),
      ]);

    const images = new Map<string, StoredImage>();
    for (const row of screenshots) {
      const id = (row as { id?: unknown })?.id;
      const image = asStoredImage(row);
      if (image && typeof id === "string") images.set(id, image);
    }
    const vectors = new Map(embeddings.map((row) => [row.id, row.vector]));
    const texts = new Map(pageTexts.map((row) => [row.id, row.text]));

    return {
      format: "recall.backup",
      version: 2,
      exportedAt: new Date().toISOString(),
      // Inline, exactly as every earlier version of this file carried them.
      //
      // Still version 2 with a field more on each resource, for the reason
      // version 2 survived the last split: a reader takes the fields it knows
      // by name, so an older copy of Recall reads this file and ignores the
      // text, while bumping the number would make it refuse the file outright.
      // The field is in the file because a backup that quietly left part of the
      // library behind would be the worse surprise — and the setting says so
      // before anything is stored.
      resources: resources.map((resource) => {
        const image = images.get(resource.id);
        return {
          ...resource,
          screenshot: image ? imageToDataUrl(image) : undefined,
          embedding: vectors.get(resource.id),
          pageText: texts.get(resource.id),
        };
      }),
      collections,
      relationships,
      viewHistory,
    };
  }

  /**
   * Merges a backup into the current library rather than replacing it, matching
   * on the canonical URL so restoring a backup of a page you have since
   * re-captured does not leave you with two copies. The newer `updatedAt` wins.
   *
   * A matched record keeps its own identity — id, URL and creation date. Only
   * the descriptive fields are taken from the file.
   */
  async importSnapshot(snapshot: unknown): Promise<{ added: number; merged: number; rejected: number }> {
    const parsed = parseSnapshot(snapshot);

    const existing = await this.listResources();
    const byId = new Map(existing.map((row) => [row.id, row]));
    const byUrl = new Map(existing.filter((row) => row.normalizedUrl).map((row) => [row.normalizedUrl, row]));

    let added = 0;
    let merged = 0;
    const toWrite: PortableResource[] = [];

    for (const incoming of parsed.resources) {
      const current =
        byId.get(incoming.id) ?? (incoming.normalizedUrl ? byUrl.get(incoming.normalizedUrl) : undefined);
      if (!current) {
        toWrite.push(incoming);
        added += 1;
        continue;
      }
      const incomingIsNewer = new Date(incoming.updatedAt).getTime() > new Date(current.updatedAt).getTime();
      if (incomingIsNewer) {
        // A merge updates what a record *says*, never where it points. The file
        // being restored is not necessarily one you exported: keeping the
        // incoming URL here would let a crafted backup collide with an entry
        // you already trust and quietly repoint it, inheriting that entry's id,
        // its links and its place in the library while the only thing you are
        // told is a count.
        toWrite.push({
          ...incoming,
          id: current.id,
          url: current.url,
          normalizedUrl: current.normalizedUrl,
          createdAt: current.createdAt,
        });
        merged += 1;
      }
    }

    const database = await this.database();
    const transaction = database.transaction(
      ["resources", "collections", "relationships", "view_history", "screenshots", "embeddings", "page_text"],
      "readwrite",
    );
    for (const row of toWrite) {
      const { resource, screenshot, embedding, pageText } = splitPortable(row);
      transaction.objectStore("resources").put(resource);

      // A merge takes the file's version of every descriptive field, and the
      // screenshot is one of them — so a record arriving without an image
      // clears the image that was there. That is what happened before these
      // fields moved off the row, and a restore is not the place to change it.
      const image = screenshot ? dataUrlToImage(screenshot) : undefined;
      if (image) transaction.objectStore("screenshots").put({ id: resource.id, ...image });
      else transaction.objectStore("screenshots").delete(resource.id);

      if (embedding?.length) {
        transaction
          .objectStore("embeddings")
          .put({ id: resource.id, vector: embedding } satisfies StoredEmbedding);
      }

      // Written when the file has it, left alone when it does not — the same
      // rule `putPortableResource` follows, and for a sharper reason here. A
      // backup exported with the setting off carries no page text at all, so
      // deleting on absence would mean restoring a copy of your own library
      // forgot the text of every page in it.
      if (pageText) {
        transaction
          .objectStore("page_text")
          .put({ id: resource.id, text: pageText } satisfies StoredPageText);
      }
    }
    for (const row of parsed.collections) transaction.objectStore("collections").put(row);
    for (const row of parsed.relationships) transaction.objectStore("relationships").put(row);
    for (const row of parsed.viewHistory) transaction.objectStore("view_history").put(row);
    await transactionDone(transaction);

    void this.requestPersistence();
    notifyMemoryChanged();
    return { added, merged, rejected: parsed.rejected };
  }
}

/** Keeps the rows a validator accepted, and counts the ones it refused. */
function validateRows<T>(value: unknown, validate: (row: unknown) => T | undefined) {
  if (!Array.isArray(value)) return { rows: [] as T[], rejected: 0 };
  const rows = value
    .slice(0, LIMITS.rows)
    .map(validate)
    .filter((row): row is T => row !== undefined);
  return { rows, rejected: value.length - rows.length };
}

/**
 * Accepts a version 2 backup, a legacy version 1 backup, or a bare resource
 * array — and refuses anything else before a single row is trusted.
 *
 * `format` and `version` were never looked at: a file that was merely
 * `{"resources":[…]}` with junk in the other keys was accepted whole. They are
 * checked here, but only when present, because refusing a file *for lacking a
 * field* would turn a stricter reader into a reason someone cannot get their own
 * library back. A file that says what it is has to say the right thing; a file
 * that says nothing is judged by its rows.
 */
export function parseSnapshot(value: unknown): {
  resources: PortableResource[];
  collections: Collection[];
  relationships: MemoryRelationship[];
  viewHistory: ViewHistoryRecord[];
  /** Rows that did not survive validation, so the UI can say so. */
  rejected: number;
} {
  const envelope = (Array.isArray(value) || !value || typeof value !== "object" ? {} : value) as Record<
    string,
    unknown
  >;

  if (envelope.format !== undefined && envelope.format !== "recall.backup") {
    throw new Error("This file is not a Recall backup.");
  }
  // Refusing to read a newer format is the honest failure. Importing it would
  // mean silently dropping whatever that version added, and the merge keeps the
  // later `updatedAt` — so the half-understood copy would then outrank the real
  // one on every subsequent restore.
  if (typeof envelope.version === "number" && envelope.version > 2) {
    throw new Error("This backup was made by a newer version of Recall.");
  }

  const rawResources = Array.isArray(value) ? value : (envelope.resources as unknown[] | undefined);

  if (!Array.isArray(rawResources)) {
    throw new Error("This file does not look like a Recall backup.");
  }
  if (rawResources.length > LIMITS.rows) {
    throw new Error(`This backup holds ${rawResources.length} resources, more than Recall will import.`);
  }

  const resources = validateRows(rawResources, (row) => migratePortableResource(row));

  if (!resources.rows.length && rawResources.length) {
    throw new Error("This backup contains no readable resources.");
  }

  const collections = validateRows(envelope.collections, asCollection);
  const relationships = validateRows(envelope.relationships, asRelationship);
  const viewHistory = validateRows(envelope.viewHistory, asViewHistory);

  return {
    resources: resources.rows,
    collections: collections.rows,
    relationships: relationships.rows,
    viewHistory: viewHistory.rows,
    rejected: resources.rejected + collections.rejected + relationships.rejected + viewHistory.rejected,
  };
}

export function sortResources(rows: MemoryResource[], sort: SortOrder): MemoryResource[] {
  const sorted = [...rows];
  switch (sort) {
    case "oldest":
      return sorted.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    case "title":
      return sorted.sort((a, b) => a.name.localeCompare(b.name));
    case "most-viewed":
      return sorted.sort(
        (a, b) => (b.viewCount ?? 0) - (a.viewCount ?? 0) || b.createdAt.localeCompare(a.createdAt),
      );
    case "recent":
    default:
      return sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

export const repository = new IndexedDbRepository();
