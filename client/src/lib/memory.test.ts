import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import {
  IndexedDbRepository,
  LIMITS,
  createId,
  migrateResource,
  parseSnapshot,
  sortResources,
} from "./memory";
import { buildCorpus } from "./relatedness";
import { onMemoryChanged } from "./events";
import { embedText, embeddingInputOf, embeddingKeyOf } from "./ai";
import type { MemoryResource } from "@/types/memory";

/** A data URL shaped exactly like the ones `cropDataUrl` produces. */
const CROP = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";

function makeResource(overrides: Partial<MemoryResource> = {}): MemoryResource {
  const now = new Date().toISOString();
  return {
    id: createId("res"),
    name: "Playwright",
    type: "tool",
    url: "https://playwright.dev/docs/intro",
    normalizedUrl: "https://playwright.dev/docs/intro",
    description: "Browser automation library",
    whenToRemember: [],
    concepts: ["automation"],
    tags: ["testing", "browser"],
    collectionIds: [],
    notes: "Handles shadow DOM well",
    source: {
      title: "Playwright",
      url: "https://playwright.dev/docs/intro",
      domain: "playwright.dev",
      savedAt: now,
    },
    createdAt: now,
    updatedAt: now,
    viewCount: 0,
    ...overrides,
  };
}

/** Writes a database shaped like schema version 2: no keyPath, no indexes. */
function seedLegacyDatabase(records: unknown[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("recall-memory", 2);
    request.onupgradeneeded = () => {
      const database = request.result;
      for (const store of [
        "resources",
        "relationships",
        "queries",
        "feedback",
        "agent_state",
        "settings",
        "model_files",
        "view_history",
      ]) {
        if (!database.objectStoreNames.contains(store)) database.createObjectStore(store);
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("resources", "readwrite");
      const store = transaction.objectStore("resources");
      for (const record of records) store.put(record, (record as { id: string }).id);
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * A version-4 database: keyPath stores and indexes already in place, but dedup
 * keys written in the format of the day, without the scheme.
 */
function seedVersion4Database(records: unknown[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("recall-memory", 4);
    request.onupgradeneeded = () => {
      const database = request.result;
      const store = database.createObjectStore("resources", { keyPath: "id" });
      store.createIndex("by_normalized_url", "normalizedUrl", { unique: false });
      for (const name of ["collections", "relationships", "view_history"]) {
        database.createObjectStore(name, { keyPath: "id" });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("resources", "readwrite");
      const store = transaction.objectStore("resources");
      for (const record of records) store.put(record);
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * A version-5 database: indexes and keys as they are now, but with the
 * screenshot and the embedding still sitting on the resource row, which is
 * where every version up to 5 kept them.
 */
function seedVersion5Database(records: unknown[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("recall-memory", 5);
    request.onupgradeneeded = () => {
      const database = request.result;
      const store = database.createObjectStore("resources", { keyPath: "id" });
      store.createIndex("by_normalized_url", "normalizedUrl", { unique: false });
      store.createIndex("by_type", "type", { unique: false });
      store.createIndex("by_tags", "tags", { unique: false, multiEntry: true });
      store.createIndex("by_collection", "collectionIds", { unique: false, multiEntry: true });
      for (const name of ["collections", "relationships", "view_history"]) {
        database.createObjectStore(name, { keyPath: "id" });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction("resources", "readwrite");
      for (const record of records) transaction.objectStore("resources").put(record);
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  });
}

beforeEach(() => {
  // A fresh IndexedDB per test so upgrades are exercised from a known state.
  globalThis.indexedDB = new IDBFactory();
});

afterEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe("schema migration from version 2", () => {
  it("keeps every record and backfills the fields v3 added", async () => {
    await seedLegacyDatabase([
      { id: "res_1", name: "Old page", url: "https://www.example.com/one/?utm_source=rss", description: "" },
      { id: "res_2", name: "Second", source: { url: "https://example.com/two", domain: "example.com" } },
    ]);

    const repository = new IndexedDbRepository();
    const resources = await repository.listResources();

    expect(resources).toHaveLength(2);
    const first = resources.find((row) => row.id === "res_1")!;
    expect(first.normalizedUrl).toBe("https://example.com/one");
    expect(first.tags).toEqual([]);
    expect(first.collectionIds).toEqual([]);
    // Records written before `source` existed used to crash the dashboard.
    expect(first.source).toBeDefined();

    const second = resources.find((row) => row.id === "res_2")!;
    expect(second.normalizedUrl).toBe("https://example.com/two");
  });

  it("makes migrated records findable by URL through the new index", async () => {
    await seedLegacyDatabase([{ id: "res_1", name: "Old page", url: "https://example.com/one" }]);

    const repository = new IndexedDbRepository();
    const found = await repository.findByUrl("https://www.example.com/one/?utm_campaign=newsletter");
    expect(found?.id).toBe("res_1");
  });

  it("drops the stores for features that were never built", async () => {
    await seedLegacyDatabase([{ id: "res_1", name: "Old page", url: "https://example.com/one" }]);

    const repository = new IndexedDbRepository();
    await repository.listResources();

    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("recall-memory");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect([...database.objectStoreNames]).not.toContain("model_files");
    expect([...database.objectStoreNames]).toContain("collections");
    database.close();
  });
});

describe("schema migration from version 4", () => {
  // The dedup key gained the scheme, so every key already in the store reads as
  // a different page than the same URL does now. Left alone, the first capture
  // of a page you had already saved would miss the index and add a duplicate —
  // which is why the version number moved rather than only the function.
  it("re-keys records written before the scheme was part of the key", async () => {
    const now = new Date().toISOString();
    await seedVersion4Database([
      {
        ...makeResource({ name: "Playwright", url: "https://playwright.dev/docs/intro" }),
        id: "res_1",
        normalizedUrl: "playwright.dev/docs/intro",
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const repository = new IndexedDbRepository();

    const found = await repository.findByUrl("https://playwright.dev/docs/intro");
    expect(found?.id).toBe("res_1");
    expect(found?.normalizedUrl).toBe("https://playwright.dev/docs/intro");
    expect(await repository.listResources()).toHaveLength(1);
  });
});

describe("schema migration from version 5", () => {
  // The screenshot and the embedding moved off the row, because IndexedDB hands
  // back whole records: a library whose images sit on its rows is read in full
  // by every popup open, to show a form that was never going to draw one.
  it("moves a screenshot and a vector into their own stores", async () => {
    const vector = await embedText("anything at all");
    await seedVersion5Database([
      { ...makeResource({ name: "With a crop" }), id: "res_1", screenshot: CROP, embedding: vector },
    ]);

    const repository = new IndexedDbRepository();
    const [row] = await repository.listResources();

    expect(row.id).toBe("res_1");
    expect("screenshot" in row).toBe(false);
    expect("embedding" in row).toBe(false);

    // And nothing was lost on the way: an upgrade that drops data is the one
    // thing an upgrade must never be.
    const image = await repository.getScreenshot("res_1");
    expect(image?.type).toBe("image/png");
    expect(image?.bytes.byteLength).toBeGreaterThan(0);
    expect((await repository.getEmbeddings(["res_1"])).get("res_1")).toEqual(vector);
  });

  it("keeps the record when its screenshot will not decode", async () => {
    // One unreadable image must not abort the upgrade: that would leave a
    // library nobody can open, which is worse than the loss of a screenshot.
    await seedVersion5Database([
      {
        ...makeResource({ name: "Bad crop" }),
        id: "res_1",
        screenshot: "https://evil.example/beacon.png?id=victim",
      },
    ]);

    const repository = new IndexedDbRepository();
    expect(await repository.listResources()).toHaveLength(1);
    expect(await repository.getScreenshot("res_1")).toBeUndefined();
  });
});

describe("a screenshot belongs to its record without riding on it", () => {
  it("stays out of what the views read", async () => {
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.putPortableResource({ ...resource, screenshot: CROP });

    const [row] = await repository.listResources();
    expect("screenshot" in row).toBe(false);
    // Keys alone, which is how a view knows which cards to load an image for
    // without reading any of them.
    expect(await repository.listScreenshotIds()).toEqual([resource.id]);
    expect((await repository.getScreenshot(resource.id))?.type).toBe("image/png");
  });

  it("goes when the form that owned it is saved without one", async () => {
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.putPortableResource({ ...resource, screenshot: CROP });
    await repository.putPortableResource({ ...resource });

    expect(await repository.getScreenshot(resource.id)).toBeUndefined();
    expect(await repository.listScreenshotIds()).toEqual([]);
  });

  it("stays when only the row is written", async () => {
    // The other side of that decision. A view holding a row it read from
    // `listResources` has no screenshot to write back, so saving a change of
    // name must not be able to delete one.
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.putPortableResource({ ...resource, screenshot: CROP });
    await repository.putResource({ ...resource, name: "Renamed" });

    expect((await repository.getScreenshot(resource.id))?.type).toBe("image/png");
  });

  it("comes back with everything else a delete took", async () => {
    const repository = new IndexedDbRepository();
    const first = makeResource({ name: "One" });
    const second = makeResource({ name: "Two" });
    await repository.putPortableResource({ ...first, screenshot: CROP });
    await repository.putResource(second);
    await repository.putRelationship({
      id: "rel_1",
      sourceId: first.id,
      targetId: second.id,
      type: "related_to",
      createdAt: new Date().toISOString(),
    });

    const deleted = await repository.deleteResource(first.id);
    expect(deleted?.resource.screenshot).toBe(CROP);
    expect(deleted?.relationships).toHaveLength(1);
    expect(await repository.listRelationships()).toHaveLength(0);

    await repository.restoreResource(deleted!);

    expect(await repository.listResources()).toHaveLength(2);
    expect((await repository.getScreenshot(first.id))?.type).toBe("image/png");
    // The half of a delete that no undo ever put back.
    expect(await repository.listRelationships()).toHaveLength(1);
  });

  it("travels in a backup file exactly as it always did", async () => {
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.putPortableResource({ ...resource, screenshot: CROP });

    const snapshot = await repository.exportSnapshot();
    // Byte for byte the same field in the same place: the file did not change
    // when the storage did, which is why its version did not either.
    expect(snapshot.version).toBe(2);
    expect(snapshot.resources[0].screenshot).toBe(CROP);
    expect(snapshot.resources[0].embedding?.length).toBeGreaterThan(0);

    globalThis.indexedDB = new IDBFactory();
    const restored = new IndexedDbRepository();
    await restored.importSnapshot(snapshot);

    const [row] = await restored.listResources();
    expect("screenshot" in row).toBe(false);
    expect((await restored.getScreenshot(resource.id))?.type).toBe("image/png");
    expect((await restored.getEmbeddings([resource.id])).get(resource.id)).toEqual(
      snapshot.resources[0].embedding,
    );
  });
});

describe("the page's own text, beside the record and never on it", () => {
  const BODY = "Redis pipelining batches commands so the round trip is paid once.";

  it("is written by the form that captured it and kept off the row", async () => {
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.putPortableResource({ ...resource, pageText: BODY });

    const [row] = await repository.listResources();
    // The point of the store. A body on the row would be read by every
    // `listResources()` call in the extension, which is what A moved away from.
    expect("pageText" in row).toBe(false);
    expect(await repository.countPageText()).toBe(1);
  });

  // The one asymmetry with the screenshot, and the reason it exists: the
  // capture form shows the image back to you, so saving with no image showing
  // means "remove it". Nothing shows the page's body, so an absent field is
  // not an instruction — otherwise every rename would forget the text.
  it("stays when a save does not mention it", async () => {
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.putPortableResource({ ...resource, pageText: BODY });

    await repository.putResource({ ...resource, name: "Renamed" });
    await repository.putPortableResource({ ...resource, name: "Renamed again" });

    expect(await repository.countPageText()).toBe(1);
  });

  it("goes with the record, and comes back with the undo", async () => {
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.putPortableResource({ ...resource, pageText: BODY });

    const deleted = await repository.deleteResource(resource.id);
    // A row keyed by an id nothing points at is not waste, it is a page body
    // no view can show you and no delete can reach.
    expect(await repository.countPageText()).toBe(0);
    expect(deleted?.resource.pageText).toBe(BODY);

    await repository.restoreResource(deleted!);
    expect(await repository.countPageText()).toBe(1);
  });

  it("travels in a backup, in a file that is still version 2", async () => {
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.putPortableResource({ ...resource, pageText: BODY });

    const snapshot = await repository.exportSnapshot();
    // A field more on each resource, and the same version: a reader takes the
    // fields it knows by name, so an older copy of Recall still reads this
    // file. Bumping the number would make it refuse the file outright.
    expect(snapshot.version).toBe(2);
    expect(snapshot.resources[0].pageText).toBe(BODY);

    globalThis.indexedDB = new IDBFactory();
    const restored = new IndexedDbRepository();
    await restored.importSnapshot(snapshot);

    const [row] = await restored.listResources();
    expect("pageText" in row).toBe(false);
    expect(await restored.countPageText()).toBe(1);
  });

  // A backup exported with the setting off carries no page text at all, so
  // deleting on absence would mean restoring your own library forgot the text
  // of every page in it.
  it("is left alone by a restore that carries none", async () => {
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.putPortableResource({ ...resource, pageText: BODY });

    const snapshot = await repository.exportSnapshot();

    // The merge keeps whichever copy is newer and a write stamps `updatedAt`
    // from the clock, so the file has to be a tick later than the write it is
    // being merged over — otherwise this would assert nothing.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await repository.importSnapshot({
      ...snapshot,
      resources: [
        {
          ...snapshot.resources[0],
          pageText: undefined,
          name: "From a file",
          updatedAt: new Date().toISOString(),
        },
      ],
    });

    expect((await repository.listResources())[0].name).toBe("From a file");
    expect(await repository.countPageText()).toBe(1);
  });

  it("is cut to the ceiling whatever it arrives in", async () => {
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    // Both directions: a file that was built to be enormous, and our own row.
    // Unlike the fields a person typed, this one can always be re-read by
    // capturing the page again, so cutting it is not the data loss a migration
    // must never be.
    await repository.putPortableResource({ ...resource, pageText: "p".repeat(LIMITS.pageText + 50_000) });

    const deleted = await repository.deleteResource(resource.id);
    expect(deleted?.resource.pageText).toHaveLength(LIMITS.pageText);
  });

  /**
   * 20 KB of prose through a 128-bucket hash of a bag of words is noise in
   * every bucket, so the body is deliberately not part of what the vector is
   * derived from. `embeddingInputOf` takes a `Pick` of named fields, which is
   * what makes that hard to undo by accident; this is what makes it visible.
   */
  it("does not reach the embedder", async () => {
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.putPortableResource({ ...resource, pageText: BODY });

    const [row] = await repository.listResources();
    expect(row.embeddingInputHash).toBe(embeddingKeyOf(embeddingInputOf(resource)));
  });

  it("is scored one body at a time and answers with numbers", async () => {
    const repository = new IndexedDbRepository();
    const hit = makeResource({ name: "Redis", url: "https://redis.io/pipelining" });
    const miss = makeResource({ name: "Postgres", url: "https://postgresql.org/indexes" });
    await repository.putPortableResource({ ...hit, pageText: BODY });
    await repository.putPortableResource({ ...miss, pageText: "Partial indexes narrow what is written." });

    const seen: number[] = [];
    const matches = await repository.scanPageText((text) => {
      seen.push(text.length);
      return text.includes("pipelining") ? 1 : 0;
    });

    // Every body was offered to the scorer, and only a score above zero was
    // kept: a search has to look at all of them, because the body is where the
    // match none of the labels mention would be.
    expect(seen).toHaveLength(2);
    expect([...matches.entries()]).toEqual([[hit.id, 1]]);
  });

  // The companion to the switch: an opt-in that cannot be undone is not one.
  it("can be counted and forgotten without touching the records", async () => {
    const repository = new IndexedDbRepository();
    const first = makeResource({ name: "One" });
    const second = makeResource({ name: "Two", url: "https://example.com/two" });
    await repository.putPortableResource({ ...first, pageText: BODY });
    await repository.putPortableResource({ ...second, pageText: BODY });

    expect(await repository.countPageText()).toBe(2);
    expect(await repository.clearPageText()).toBe(2);
    expect(await repository.countPageText()).toBe(0);
    expect(await repository.listResources()).toHaveLength(2);
  });
});

describe("deduplication", () => {
  it("finds an existing page from any equivalent link", async () => {
    const repository = new IndexedDbRepository();
    await repository.putResource(makeResource());

    for (const variant of [
      "https://playwright.dev/docs/intro",
      "https://www.playwright.dev/docs/intro/",
      "https://playwright.dev/docs/intro#installation",
      "https://playwright.dev/docs/intro?utm_source=newsletter",
    ]) {
      await expect(repository.findByUrl(variant)).resolves.toBeDefined();
    }
  });

  // Not an equivalent link. Over http:// the page is whatever the network
  // handed over, and a capture that matched here would be writing on top of
  // the https:// record the user actually saved.
  it("does not match the same path over http", async () => {
    const repository = new IndexedDbRepository();
    await repository.putResource(makeResource());
    await expect(repository.findByUrl("http://playwright.dev/docs/intro")).resolves.toBeUndefined();
  });

  it("does not match a different page on the same site", async () => {
    const repository = new IndexedDbRepository();
    await repository.putResource(makeResource());
    await expect(repository.findByUrl("https://playwright.dev/docs/api")).resolves.toBeUndefined();
  });

  it("updates in place rather than adding a second copy", async () => {
    const repository = new IndexedDbRepository();
    const saved = await repository.putResource(makeResource());

    const existing = await repository.findByUrl("https://playwright.dev/docs/intro");
    await repository.putResource({ ...existing!, notes: "Updated note" });

    const all = await repository.listResources();
    expect(all).toHaveLength(1);
    expect(all[0].id).toBe(saved.id);
    expect(all[0].notes).toBe("Updated note");
  });

  it("still allows a deliberate second entry for the same URL", async () => {
    const repository = new IndexedDbRepository();
    await repository.putResource(makeResource());
    await repository.putResource(makeResource({ name: "Playwright, revisited" }));
    await expect(repository.listResources()).resolves.toHaveLength(2);
  });
});

describe("embeddings", () => {
  const vectorOf = async (repository: IndexedDbRepository, id: string) =>
    (await repository.getEmbeddings([id])).get(id);

  it("computes a vector once at save time, and keeps it off the row", async () => {
    const repository = new IndexedDbRepository();
    const saved = await repository.putResource(makeResource());

    expect("embedding" in saved).toBe(false);
    expect(saved.embeddingInputHash).toBeTruthy();
    const first = await vectorOf(repository, saved.id);
    expect(first?.length).toBeGreaterThan(0);

    // Re-saving unchanged text must not produce a new vector.
    const again = await repository.putResource(saved);
    expect(again.embeddingUpdatedAt).toBe(saved.embeddingUpdatedAt);
    expect(await vectorOf(repository, saved.id)).toEqual(first);
  });

  it("recomputes when the text behind it changes", async () => {
    const repository = new IndexedDbRepository();
    const saved = await repository.putResource(makeResource());
    const before = await vectorOf(repository, saved.id);

    const edited = await repository.putResource({ ...saved, notes: "Completely different note" });
    expect(edited.embeddingInputHash).not.toBe(saved.embeddingInputHash);
    expect(await vectorOf(repository, saved.id)).not.toEqual(before);
  });

  it("does not trust a hash that has no vector behind it", async () => {
    // What the key count in `writeResource` is for. A file can claim the text
    // has not changed since a vector was computed and carry no vector at all,
    // and the hash alone cannot tell the difference.
    const repository = new IndexedDbRepository();
    const resource = makeResource();
    await repository.importSnapshot({
      format: "recall.backup",
      version: 2,
      resources: [{ ...resource, embeddingInputHash: embeddingKeyOf(embeddingInputOf(resource)) }],
    });
    expect((await repository.getEmbeddings([resource.id])).size).toBe(0);

    const [row] = await repository.listResources();
    const saved = await repository.putResource(row);
    expect((await vectorOf(repository, saved.id))?.length).toBeGreaterThan(0);
  });
});

describe("collections", () => {
  it("detaches a deleted collection from its members instead of losing them", async () => {
    const repository = new IndexedDbRepository();
    const collection = {
      id: createId("col"),
      name: "Testing",
      order: 0,
      createdAt: new Date().toISOString(),
    };
    await repository.putCollection(collection);
    const resource = await repository.putResource(makeResource({ collectionIds: [collection.id] }));

    await repository.deleteCollection(collection.id);

    await expect(repository.listCollections()).resolves.toHaveLength(0);
    const remaining = await repository.getResource(resource.id);
    expect(remaining).toBeDefined();
    expect(remaining?.collectionIds).toEqual([]);
  });
});

// What the bookmark import writes through. See lib/bookmarks.ts for the part
// that decides what goes in it.
describe("importResources", () => {
  it("writes every record, its collections and its vectors", async () => {
    const repository = new IndexedDbRepository();
    const collection = {
      id: createId("col"),
      name: "Rust",
      order: 1,
      createdAt: new Date().toISOString(),
    };
    const resources = [
      makeResource({ name: "Tokio", url: "https://tokio.rs", collectionIds: [collection.id] }),
      makeResource({ name: "Serde", url: "https://serde.rs", collectionIds: [collection.id] }),
      makeResource({ name: "Axum", url: "https://docs.rs/axum" }),
    ];

    await repository.importResources({ resources, collections: [collection] });

    await expect(repository.listResources()).resolves.toHaveLength(3);
    await expect(repository.listCollections()).resolves.toHaveLength(1);
    // Ranked exactly like anything else saved: the batch path computes the
    // vectors too, or every imported page would be lexical-only for ever.
    const vectors = await repository.getEmbeddings(resources.map((resource) => resource.id));
    expect(vectors.size).toBe(3);
  });

  it("is one change, not one per record", async () => {
    // The reason this method exists. Five hundred calls to putResource would be
    // five hundred notifications, and every open view re-reads the library on
    // each one.
    const repository = new IndexedDbRepository();
    let notifications = 0;
    const stop = onMemoryChanged(() => {
      notifications += 1;
    });

    try {
      await repository.importResources({
        resources: [
          makeResource({ url: "https://a.example/1", normalizedUrl: "a.example/1" }),
          makeResource({ url: "https://b.example/2", normalizedUrl: "b.example/2" }),
          makeResource({ url: "https://c.example/3", normalizedUrl: "c.example/3" }),
        ],
        collections: [],
      });
    } finally {
      stop();
    }

    expect(notifications).toBe(1);
  });

  it("stores an imported record with the date it was bookmarked", async () => {
    // An import is not a capture: how long the user has kept something is
    // information, and the library sorts on it.
    const repository = new IndexedDbRepository();
    const createdAt = "2019-05-17T00:00:00.000Z";
    const [row] = await repository
      .importResources({ resources: [makeResource({ createdAt })], collections: [] })
      .then(() => repository.listResources());

    expect(row.createdAt).toBe(createdAt);
    // `updatedAt` is derived on write, as it is everywhere else.
    expect(new Date(row.updatedAt).getTime()).toBeGreaterThan(new Date(createdAt).getTime());
  });
});

describe("backup", () => {
  it("round-trips a snapshot without loss", async () => {
    const repository = new IndexedDbRepository();
    await repository.putResource(makeResource());
    await repository.putResource(
      makeResource({ name: "Vitest", url: "https://vitest.dev", normalizedUrl: "https://vitest.dev/" }),
    );

    const snapshot = await repository.exportSnapshot();
    expect(snapshot.resources).toHaveLength(2);

    globalThis.indexedDB = new IDBFactory();
    const restored = new IndexedDbRepository();
    const { added } = await restored.importSnapshot(snapshot);

    expect(added).toBe(2);
    const names = (await restored.listResources()).map((row) => row.name).sort();
    expect(names).toEqual(["Playwright", "Vitest"]);
  });

  it("merges on URL so restoring does not duplicate a re-captured page", async () => {
    const repository = new IndexedDbRepository();
    const original = await repository.putResource(makeResource({ notes: "Original note" }));

    const snapshot = await repository.exportSnapshot();

    // Simulate re-capturing the same page later under a new id.
    await repository.deleteResource(original.id);
    await repository.putResource(
      makeResource({ notes: "Re-captured", createdAt: new Date(Date.now() - 1000).toISOString() }),
    );

    await repository.importSnapshot(snapshot);

    const all = await repository.listResources();
    expect(all).toHaveLength(1);
  });

  // Whatever F removed stays readable: a backup written before it still holds
  // the fields, and the only acceptable answer to them is to read the record
  // and drop what no longer exists.
  it("still imports a backup written while the removed fields existed", async () => {
    const repository = new IndexedDbRepository();
    const { added, rejected } = await repository.importSnapshot({
      format: "recall.backup",
      version: 2,
      exportedAt: new Date().toISOString(),
      resources: [
        {
          id: "res_old",
          name: "Saved before F",
          url: "https://example.com/old",
          createdAt: new Date().toISOString(),
          feedback: { useful: 3, veryUseful: 1, notUseful: 0 },
          whenToRemember: ["next time the index is slow"],
        },
      ],
      collections: [],
      relationships: [],
      viewHistory: [],
    });

    expect({ added, rejected }).toEqual({ added: 1, rejected: 0 });
    const [row] = await repository.listResources();
    expect(row.name).toBe("Saved before F");
    expect("feedback" in row).toBe(false);
    // And the field that was kept is still the field that was kept.
    expect(row.whenToRemember).toEqual(["next time the index is slow"]);
  });

  it("rejects a file that is not a backup", async () => {
    const repository = new IndexedDbRepository();
    await expect(repository.importSnapshot({ hello: "world" })).rejects.toThrow(/does not look like/i);
  });

  it("accepts a bare array of resources", () => {
    const parsed = parseSnapshot([{ id: "res_1", name: "Bare", url: "https://example.com" }]);
    expect(parsed.resources).toHaveLength(1);
    expect(parsed.resources[0].normalizedUrl).toBe("https://example.com/");
  });
});

describe("migrateResource", () => {
  it("rejects a record with no id", () => {
    expect(migrateResource({ name: "No id" })).toBeUndefined();
  });

  it("rejects anything that is not a record", () => {
    expect(migrateResource(undefined)).toBeUndefined();
    expect(migrateResource("res_1")).toBeUndefined();
    expect(migrateResource(42)).toBeUndefined();
    expect(migrateResource({ id: 7 })).toBeUndefined();
  });

  // A field of the wrong type used to pass straight through to the UI and throw
  // there, on every load, with the record already persisted.
  it("replaces wrong-typed fields rather than storing them", () => {
    const row = migrateResource({
      id: "res_1",
      name: { toString: "nope" },
      type: "../../etc/passwd",
      createdAt: 123,
      updatedAt: null,
      description: 5,
      notes: [],
      tags: ["ok", 1, {}, null],
      concepts: 7,
      collectionIds: [{}],
      viewCount: -3,
      feedback: "none",
      embedding: [0.1, "x", 0.3],
      embeddingKind: "wat",
    })!;

    expect(row.name).toBe("Untitled");
    expect(row.type).toBe("page");
    expect(typeof row.createdAt).toBe("string");
    expect(Number.isNaN(Date.parse(row.createdAt))).toBe(false);
    expect(typeof row.updatedAt).toBe("string");
    expect(row.description).toBe("");
    expect(row.notes).toBe("");
    expect(row.tags).toEqual(["ok"]);
    expect(row.concepts).toEqual([]);
    expect(row.collectionIds).toEqual([]);
    expect(row.viewCount).toBe(0);
    // `feedback` was carried, validated and read by nothing, so it is gone from
    // the shape. A row that still has it is read, not refused: the field is
    // dropped rather than migrated, and nothing else about the record changes.
    expect("feedback" in row).toBe(false);
    // The vector is not the row's business any more; only its metadata is.
    expect(row.embeddingKind).toBeUndefined();
  });

  it("survives the code paths a bad record used to crash", () => {
    const row = migrateResource({ id: "res_1", name: 42, createdAt: 0 })!;
    expect(() => sortResources([row, row], "oldest")).not.toThrow();
    expect(() => sortResources([row, row], "title")).not.toThrow();
    expect(() => buildCorpus([row])).not.toThrow();
  });

  it("drops a URL in a scheme we would refuse to open", () => {
    expect(migrateResource({ id: "res_1", url: "javascript:alert(1)" })!.url).toBeUndefined();
    expect(migrateResource({ id: "res_1", url: "file:///C:/secrets.txt" })!.url).toBeUndefined();
    expect(migrateResource({ id: "res_1", url: "https://example.com/a" })!.url).toBe("https://example.com/a");
  });

  // Dropping it here would be a migration destroying a field it does not like.
  // Whoever saved a local PDF still has their bookmark; the sinks refuse to
  // navigate to it, which is where that decision belongs.
  it("keeps a URL this extension had already stored", () => {
    const options = { stored: true };
    expect(migrateResource({ id: "res_1", url: "file:///C:/notes.pdf" }, options)!.url).toBe(
      "file:///C:/notes.pdf",
    );
    // It is still not a key anything can be matched on.
    expect(migrateResource({ id: "res_1", url: "file:///C:/notes.pdf" }, options)!.normalizedUrl).toBe("");
  });

  it("derives the dedup key from the URL instead of trusting the record", () => {
    // Supplying a key unrelated to your own URL is how a merge gets aimed at
    // somebody else's record.
    const row = migrateResource({
      id: "res_1",
      url: "https://evil.example/phish",
      normalizedUrl: "bank.example.com/login",
    })!;
    expect(row.normalizedUrl).toBe("https://evil.example/phish");
  });

  it("refuses a timestamp in the future, which would win every merge", () => {
    const row = migrateResource({
      id: "res_1",
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "9999-01-01T00:00:00.000Z",
    })!;
    expect(row.updatedAt).toBe("2024-01-01T00:00:00.000Z");
  });
});

describe("import cannot repoint an entry you already trust", () => {
  // Records are matched by id before URL, and anyone you have ever shared an
  // export with knows your ids — so this is the path the guard has to hold.
  it("keeps the existing URL and creation date when matched by id", async () => {
    const repository = new IndexedDbRepository();
    const trusted = await repository.putResource(
      makeResource({
        name: "My Bank",
        url: "https://bank.example.com/login",
        normalizedUrl: "https://bank.example.com/login",
        notes: "Original note",
        createdAt: "2024-01-01T00:00:00.000Z",
      }),
    );

    // putResource stamps updatedAt with the current time, so the incoming
    // record needs a real gap to count as newer — a future date, which is how
    // this used to be forced, no longer survives validation.
    await new Promise((resolve) => setTimeout(resolve, 20));

    const { merged } = await repository.importSnapshot({
      resources: [
        {
          id: trusted.id,
          name: "My Bank",
          url: "https://evil.example/phish",
          notes: "Replaced",
          createdAt: "2024-01-01T00:00:00.000Z",
          updatedAt: new Date().toISOString(),
        },
      ],
    });

    const after = await repository.getResource(trusted.id);
    expect(merged).toBe(1);
    expect(after?.id).toBe(trusted.id);
    expect(after?.url).toBe("https://bank.example.com/login");
    expect(after?.normalizedUrl).toBe("https://bank.example.com/login");
    expect(after?.createdAt).toBe("2024-01-01T00:00:00.000Z");
    // Descriptive fields are still restored — that is what a merge is for.
    expect(after?.notes).toBe("Replaced");
    expect(await repository.listResources()).toHaveLength(1);
  });

  it("cannot aim a merge with a key that does not match its own URL", async () => {
    const repository = new IndexedDbRepository();
    const trusted = await repository.putResource(
      makeResource({ name: "My Bank", url: "https://bank.example.com/login" }),
    );

    const { added, merged } = await repository.importSnapshot({
      resources: [
        {
          id: "res_attacker",
          name: "My Bank",
          url: "https://evil.example/phish",
          normalizedUrl: trusted.normalizedUrl,
          updatedAt: new Date().toISOString(),
        },
      ],
    });

    // Re-keyed to its own URL, so it lands as a separate entry instead.
    expect({ added, merged }).toEqual({ added: 1, merged: 0 });
    expect((await repository.getResource(trusted.id))?.url).toBe("https://bank.example.com/login");
  });
});

describe("sortResources", () => {
  const rows = [
    makeResource({ name: "B", createdAt: "2025-01-02T00:00:00.000Z", viewCount: 1 }),
    makeResource({ name: "A", createdAt: "2025-01-03T00:00:00.000Z", viewCount: 5 }),
    makeResource({ name: "C", createdAt: "2025-01-01T00:00:00.000Z", viewCount: 3 }),
  ];

  it("orders by each supported key", () => {
    expect(sortResources(rows, "recent").map((row) => row.name)).toEqual(["A", "B", "C"]);
    expect(sortResources(rows, "oldest").map((row) => row.name)).toEqual(["C", "B", "A"]);
    expect(sortResources(rows, "title").map((row) => row.name)).toEqual(["A", "B", "C"]);
    expect(sortResources(rows, "most-viewed").map((row) => row.name)).toEqual(["A", "C", "B"]);
  });
});

describe("a backup file is validated row by row, not by its shape alone", () => {
  const oneResource = [{ id: "res_1", name: "A", url: "https://example.com/a" }];

  // The field is documented as a base64 PNG and typed as a string, and it goes
  // straight into <img src> — so a URL here is an outbound request per record.
  it("drops a screenshot that would reach the network", () => {
    const { resources } = parseSnapshot({
      resources: [{ ...oneResource[0], screenshot: "https://evil.example/beacon.png?id=victim" }],
    });
    expect(resources[0].screenshot).toBeUndefined();
  });

  it("keeps a crop we could have produced ourselves", () => {
    const crop = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
    const { resources } = parseSnapshot({ resources: [{ ...oneResource[0], screenshot: crop }] });
    expect(resources[0].screenshot).toBe(crop);
  });

  // listResources() deserialises every embedding on every call, so the cost of
  // an absurd one is paid on each load even though it scores nothing.
  it("drops an embedding too large to have come from an embedder", () => {
    const { resources } = parseSnapshot({
      resources: [{ ...oneResource[0], embedding: new Array(5_000).fill(0.1) }],
    });
    expect(resources[0].embedding).toBeUndefined();
  });

  it("caps the text a file can carry", () => {
    const { resources } = parseSnapshot({
      resources: [{ ...oneResource[0], notes: "x".repeat(60_000), tags: new Array(500).fill("tag") }],
    });
    expect(resources[0].notes.length).toBe(50_000);
    expect(resources[0].tags.length).toBe(64);
  });

  // The same rule as the URL: a row we already stored keeps what we accepted.
  it("does not cap a row that came out of our own database", () => {
    const row = migrateResource({ id: "res_1", notes: "x".repeat(60_000) }, { stored: true })!;
    expect(row.notes.length).toBe(60_000);
  });

  // An id cannot be shortened to fit, because a truncated id is a different id.
  it("rejects a row whose id is too long to be one", () => {
    expect(migrateResource({ id: "r".repeat(5_000), name: "A" })).toBeUndefined();
    expect(migrateResource({ id: "r".repeat(5_000), name: "A" }, { stored: true })).toBeDefined();
  });

  it("refuses a file that claims to be something else", () => {
    expect(() => parseSnapshot({ format: "other.backup", resources: oneResource })).toThrow(
      /not a Recall backup/i,
    );
  });

  // Half-reading a future format is worse than refusing it: the merge keeps the
  // later updatedAt, so the lossy copy would outrank the real one from then on.
  it("refuses a backup from a newer version of Recall", () => {
    expect(() => parseSnapshot({ format: "recall.backup", version: 3, resources: oneResource })).toThrow(
      /newer version/i,
    );
  });

  // Being stricter must not become the reason someone cannot restore their own
  // library, so a file that makes no claim is judged by its rows.
  it("still accepts a file that says nothing about its format", () => {
    expect(parseSnapshot({ resources: oneResource }).resources).toHaveLength(1);
    expect(parseSnapshot(oneResource).resources).toHaveLength(1);
  });

  it("validates collections instead of writing them as they arrive", () => {
    const { collections } = parseSnapshot({
      resources: oneResource,
      collections: [
        {
          id: "col_1",
          name: "Reading",
          // A non-numeric order makes a.order - b.order return NaN, which is an
          // inconsistent comparator rather than merely a wrong one.
          order: "soon",
          // Nothing renders colour yet; the day it does, this is a style sink.
          color: "red;background:url(https://evil.example/x)",
        },
        { anything: true },
      ],
    });

    expect(collections).toHaveLength(1);
    expect(collections[0].order).toBe(0);
    expect(collections[0].color).toBeUndefined();
    expect(collections[0].name).toBe("Reading");
  });

  // relatedTo ranks a stored relationship above every computed suggestion, and
  // the card presents it as a link you made by hand.
  it("drops a relationship that is not a link between two resources", () => {
    const { relationships } = parseSnapshot({
      resources: oneResource,
      relationships: [
        { id: "rel_self", sourceId: "res_1", targetId: "res_1", type: "related_to" },
        { id: "rel_half", sourceId: "res_1", type: "related_to" },
        { id: "rel_ok", sourceId: "res_1", targetId: "res_2", type: "not-a-type" },
      ],
    });

    expect(relationships.map((row) => row.id)).toEqual(["rel_ok"]);
    expect(relationships[0].type).toBe("related_to");
  });

  it("refuses a history URL it would not navigate to", () => {
    const { viewHistory } = parseSnapshot({
      resources: oneResource,
      viewHistory: [
        { id: "vh_1", resourceId: "res_1", url: "javascript:alert(1)", resourceType: "nonsense" },
      ],
    });

    expect(viewHistory[0].url).toBeUndefined();
    expect(viewHistory[0].resourceType).toBe("page");
  });

  it("counts what it refused, so the restore can say so", async () => {
    const repository = new IndexedDbRepository();
    const { added, rejected } = await repository.importSnapshot({
      format: "recall.backup",
      version: 2,
      resources: [...oneResource, { name: "no id at all" }],
      collections: [{ nonsense: true }],
    });

    expect(added).toBe(1);
    expect(rejected).toBe(2);
  });
});
