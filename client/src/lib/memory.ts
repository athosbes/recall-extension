import type {
  Collection,
  MemoryRelationship,
  MemoryResource,
  MemorySnapshot,
  ResourceFeedback,
  ResourceFilter,
  ResourceType,
  SortOrder,
  ViewHistoryRecord,
} from "@/types/memory";
import { domainOf, normalizeUrl, safeHttpUrl } from "@/lib/url";
import { notifyMemoryChanged } from "@/lib/events";
import { embedText, embeddingInputOf, hashText } from "@/lib/ai";

const DATABASE_NAME = "recall-memory";
// 4 re-runs every resource through migrateResource, which validates field types
// rather than only filling in absent ones. A row persisted before that — from a
// restored backup carrying, say, a numeric createdAt — would otherwise keep
// throwing in the UI on every load, and the only way to delete it is a UI that
// has already crashed.
const DATABASE_VERSION = 4;

type StoreName = "resources" | "collections" | "relationships" | "view_history";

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
  putResource(resource: MemoryResource): Promise<MemoryResource>;
  deleteResource(id: string): Promise<void>;
  queryResources(filter: ResourceFilter, sort: SortOrder): Promise<MemoryResource[]>;

  listCollections(): Promise<Collection[]>;
  putCollection(collection: Collection): Promise<void>;
  deleteCollection(id: string): Promise<void>;

  listRelationships(): Promise<MemoryRelationship[]>;
  putRelationship(relationship: MemoryRelationship): Promise<void>;
  deleteRelationship(id: string): Promise<void>;

  listViewHistory(): Promise<ViewHistoryRecord[]>;
  recordResourceView(resourceId: string, query: string): Promise<void>;

  exportSnapshot(): Promise<MemorySnapshot>;
  importSnapshot(snapshot: unknown): Promise<{ added: number; merged: number }>;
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

// --- validation -------------------------------------------------------------

const RESOURCE_TYPES = new Set<string>(["page", "document", "tool", "script", "note", "documentation"]);

const EMBEDDING_KINDS = new Set<string>(["deterministic", "litert"]);

const asString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

const asOptionalString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

const asCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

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

/** A vector only if every element is a real number; a stale one is cheap to rebuild. */
function asEmbedding(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ok = value.every((entry) => typeof entry === "number" && Number.isFinite(entry));
  return ok ? (value as number[]) : undefined;
}

function asFeedback(value: unknown): ResourceFeedback {
  const row = (value ?? {}) as Record<string, unknown>;
  return {
    useful: asCount(row.useful),
    veryUseful: asCount(row.veryUseful),
    notUseful: asCount(row.notUseful),
  };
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
 * The two kinds differ on exactly one point, `trustStoredUrl` — see below.
 */
export function migrateResource(
  raw: unknown,
  { trustStoredUrl = false }: { trustStoredUrl?: boolean } = {},
): MemoryResource | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;

  const id = asOptionalString(row.id);
  if (!id) return undefined;

  const source = (row.source ?? {}) as Record<string, unknown>;
  const now = new Date().toISOString();

  // A URL out of a backup is dropped unless it is one we would navigate to:
  // that field is the extension's only navigation sink, and the file it came
  // from chose every byte of it.
  //
  // A URL this extension already stored is kept exactly as it is. Someone may
  // have bookmarked a local PDF, and a migration that quietly empties a field
  // it does not like is data loss — which is the one thing a migration must
  // never be. Nothing is lost by keeping it, because both sinks that navigate
  // check the scheme for themselves.
  const rawUrl = asString(row.url) || asString(source.url);
  const url = trustStoredUrl ? rawUrl || undefined : safeHttpUrl(rawUrl);
  const name = asString(row.name, "Untitled");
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
    description: asString(row.description),
    whenToRemember: asStringArray(row.whenToRemember),
    concepts: asStringArray(row.concepts),
    tags: asStringArray(row.tags),
    collectionIds: asStringArray(row.collectionIds),
    notes: asString(row.notes),
    screenshot: asOptionalString(row.screenshot),
    // Records captured through the popup's fallback paths had no source at all,
    // which used to crash the dashboard on render.
    source: {
      title: asString(source.title) || name,
      url: url ?? "",
      domain: asString(source.domain) || domainOf(url),
      selection: asOptionalString(source.selection),
      savedAt: asTimestamp(source.savedAt, createdAt),
    },
    embedding: asEmbedding(row.embedding),
    embeddingKind: EMBEDDING_KINDS.has(asString(row.embeddingKind))
      ? (row.embeddingKind as MemoryResource["embeddingKind"])
      : undefined,
    embeddingInputHash: asOptionalString(row.embeddingInputHash),
    embeddingModel: asOptionalString(row.embeddingModel),
    embeddingUpdatedAt: asOptionalString(row.embeddingUpdatedAt),
    feedback: asFeedback(row.feedback),
    createdAt,
    updatedAt: asTimestamp(row.updatedAt, createdAt),
    lastViewedAt: asOptionalString(row.lastViewedAt),
    viewCount: asCount(row.viewCount),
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
function rebuildStore<T>(
  database: IDBDatabase,
  transaction: IDBTransaction,
  name: StoreName,
  create: (database: IDBDatabase) => IDBObjectStore,
  migrate: (row: T) => unknown,
) {
  if (!database.objectStoreNames.contains(name)) {
    create(database);
    return;
  }

  const existing = transaction.objectStore(name);
  if (existing.keyPath) return; // already migrated

  const request = existing.getAll();
  request.onsuccess = () => {
    const rows = (request.result ?? []) as T[];
    database.deleteObjectStore(name);
    const store = create(database);
    for (const row of rows) {
      const migrated = migrate(row);
      if (migrated) store.put(migrated);
    }
  };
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

  const request = store.getAll();
  request.onsuccess = () => {
    for (const row of (request.result ?? []) as unknown[]) {
      const migrated = migrateResource(row, { trustStoredUrl: true });
      if (migrated) {
        store.put(migrated);
        continue;
      }
      const id = (row as { id?: unknown })?.id;
      if (typeof id === "string" && id) store.delete(id);
    }
  };
}

export class IndexedDbRepository implements MemoryRepository {
  private databasePromise?: Promise<IDBDatabase>;

  /** Asks the browser not to evict this origin's data under storage pressure. */
  async requestPersistence() {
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

          rebuildStore(database, transaction, "resources", createResourceStore, (row) =>
            migrateResource(row, { trustStoredUrl: true }),
          );
          rebuildStore(database, transaction, "collections", createCollectionStore, (row) => row);
          rebuildStore(database, transaction, "relationships", createRelationshipStore, (row) => row);
          rebuildStore(database, transaction, "view_history", createViewHistoryStore, (row) => row);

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
    const normalizedUrl = resource.normalizedUrl || normalizeUrl(resource.url);
    const embeddingInput = embeddingInputOf(resource);
    const embeddingInputHash = String(hashText(embeddingInput));

    let { embedding, embeddingKind, embeddingModel, embeddingUpdatedAt } = resource;
    if (!embedding?.length || resource.embeddingInputHash !== embeddingInputHash) {
      embedding = await embedText(embeddingInput);
      embeddingKind = "deterministic";
      embeddingModel = "deterministic-v1";
      embeddingUpdatedAt = new Date().toISOString();
    }

    const stored: MemoryResource = {
      ...resource,
      normalizedUrl,
      embedding,
      embeddingKind,
      embeddingModel,
      embeddingUpdatedAt,
      embeddingInputHash,
      updatedAt: new Date().toISOString(),
    };

    await this.put("resources", stored);
    notifyMemoryChanged();
    return stored;
  }

  async deleteResource(id: string): Promise<void> {
    const database = await this.database();
    const transaction = database.transaction(["resources", "relationships"], "readwrite");
    transaction.objectStore("resources").delete(id);
    const relationships = (await requestToPromise(
      transaction.objectStore("relationships").getAll(),
    )) as MemoryRelationship[];
    relationships
      .filter((item) => item.sourceId === id || item.targetId === id)
      .forEach((item) => transaction.objectStore("relationships").delete(item.id));
    await transactionDone(transaction);
    notifyMemoryChanged();
  }

  async queryResources(filter: ResourceFilter, sort: SortOrder): Promise<MemoryResource[]> {
    const database = await this.database();
    const transaction = database.transaction("resources", "readonly");
    const store = transaction.objectStore("resources");

    // Narrow with an index where one applies, so filtering a large library does
    // not have to deserialize every record.
    let rows: MemoryResource[];
    if (filter.collectionId) {
      rows = (await requestToPromise(
        store.index("by_collection").getAll(filter.collectionId),
      )) as MemoryResource[];
    } else if (filter.tag) {
      rows = (await requestToPromise(store.index("by_tags").getAll(filter.tag))) as MemoryResource[];
    } else if (filter.type) {
      rows = (await requestToPromise(store.index("by_type").getAll(filter.type))) as MemoryResource[];
    } else {
      rows = (await requestToPromise(store.getAll())) as MemoryResource[];
    }

    if (filter.type) rows = rows.filter((row) => row.type === filter.type);
    if (filter.tag) rows = rows.filter((row) => row.tags.includes(filter.tag!));
    if (filter.collectionId) rows = rows.filter((row) => row.collectionIds.includes(filter.collectionId!));
    if (filter.domain) rows = rows.filter((row) => row.source.domain === filter.domain);

    return sortResources(rows, sort);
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
    const [resources, collections, relationships, viewHistory] = await Promise.all([
      this.listResources(),
      this.listCollections(),
      this.listRelationships(),
      this.listViewHistory(),
    ]);
    return {
      format: "recall.backup",
      version: 2,
      exportedAt: new Date().toISOString(),
      resources,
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
  async importSnapshot(snapshot: unknown): Promise<{ added: number; merged: number }> {
    const parsed = parseSnapshot(snapshot);

    const existing = await this.listResources();
    const byId = new Map(existing.map((row) => [row.id, row]));
    const byUrl = new Map(existing.filter((row) => row.normalizedUrl).map((row) => [row.normalizedUrl, row]));

    let added = 0;
    let merged = 0;
    const toWrite: MemoryResource[] = [];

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
      ["resources", "collections", "relationships", "view_history"],
      "readwrite",
    );
    for (const row of toWrite) transaction.objectStore("resources").put(row);
    for (const row of parsed.collections) transaction.objectStore("collections").put(row);
    for (const row of parsed.relationships) transaction.objectStore("relationships").put(row);
    for (const row of parsed.viewHistory) transaction.objectStore("view_history").put(row);
    await transactionDone(transaction);

    notifyMemoryChanged();
    return { added, merged };
  }
}

/** Accepts a version 2 backup, a legacy version 1 backup, or a bare resource array. */
export function parseSnapshot(value: unknown): {
  resources: MemoryResource[];
  collections: Collection[];
  relationships: MemoryRelationship[];
  viewHistory: ViewHistoryRecord[];
} {
  const rawResources = Array.isArray(value)
    ? value
    : ((value as { resources?: unknown })?.resources as unknown[] | undefined);

  if (!Array.isArray(rawResources)) {
    throw new Error("This file does not look like a Recall backup.");
  }

  const resources = rawResources
    .map((row) => migrateResource(row))
    .filter((row): row is MemoryResource => Boolean(row));

  if (!resources.length && rawResources.length) {
    throw new Error("This backup contains no readable resources.");
  }

  const envelope = (Array.isArray(value) ? {} : value) as Partial<MemorySnapshot>;
  return {
    resources,
    collections: Array.isArray(envelope.collections) ? envelope.collections : [],
    relationships: Array.isArray(envelope.relationships) ? envelope.relationships : [],
    viewHistory: Array.isArray(envelope.viewHistory) ? envelope.viewHistory : [],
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
