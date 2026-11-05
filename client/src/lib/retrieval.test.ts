import { describe, expect, it } from "vitest";
import { searchMemory } from "./retrieval";
import { embedText, embeddingInputOf, hashText } from "./ai";
import type { MemoryResource } from "@/types/memory";

async function makeResource(overrides: Partial<MemoryResource>): Promise<MemoryResource> {
  const now = new Date().toISOString();
  const base: MemoryResource = {
    id: overrides.id ?? "res_1",
    name: "Untitled",
    type: "page",
    url: "https://example.com/page",
    normalizedUrl: "example.com/page",
    description: "",
    whenToRemember: [],
    concepts: [],
    tags: [],
    collectionIds: [],
    notes: "",
    source: { title: "", url: "https://example.com/page", domain: "example.com", savedAt: now },
    feedback: { useful: 0, veryUseful: 0, notUseful: 0 },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  return { ...base, embedding: await embedText(embeddingInputOf(base)) };
}

describe("searchMemory", () => {
  it("finds a page by a tag alone", async () => {
    const resources = [
      await makeResource({ id: "a", name: "Some article", tags: ["kubernetes"] }),
      await makeResource({ id: "b", name: "Unrelated" }),
    ];
    const results = await searchMemory(resources, "kubernetes");
    expect(results.map((result) => result.resource.id)).toEqual(["a"]);
    expect(results[0].matchedFields).toContain("tags");
  });

  it("finds a page by its notes alone", async () => {
    const resources = [
      await makeResource({
        id: "a",
        name: "Some article",
        notes: "the trick is to debounce the resize handler",
      }),
      await makeResource({ id: "b", name: "Unrelated" }),
    ];
    const results = await searchMemory(resources, "debounce");
    expect(results.map((result) => result.resource.id)).toEqual(["a"]);
    expect(results[0].matchedFields).toContain("notes");
  });

  it("finds a page by its address", async () => {
    const resources = [
      await makeResource({
        id: "a",
        name: "Docs",
        url: "https://playwright.dev/docs",
        normalizedUrl: "playwright.dev/docs",
      }),
      await makeResource({ id: "b", name: "Unrelated" }),
    ];
    const results = await searchMemory(resources, "playwright");
    expect(results.map((result) => result.resource.id)).toEqual(["a"]);
  });

  it("ranks a title match above a description match", async () => {
    const resources = [
      await makeResource({ id: "title", name: "Postgres indexing" }),
      await makeResource({ id: "description", name: "Notes", description: "a page about postgres indexing" }),
    ];
    const results = await searchMemory(resources, "postgres");
    expect(results[0].resource.id).toBe("title");
  });

  it("returns nothing for an empty query", async () => {
    const resources = [await makeResource({ id: "a", name: "Anything" })];
    await expect(searchMemory(resources, "   ")).resolves.toEqual([]);
  });

  it("does not compute embeddings while searching", async () => {
    // A resource with no stored vector must still be searchable lexically; the
    // semantic component simply contributes nothing.
    const bare = { ...(await makeResource({ id: "a", name: "Redis caching" })), embedding: undefined };
    const results = await searchMemory([bare], "redis");
    expect(results).toHaveLength(1);
    expect(results[0].semanticScore).toBe(0);
  });
});

describe("embeddings", () => {
  it("produces a stable unit vector", async () => {
    const first = await embedText("hello world");
    const second = await embedText("hello world");
    expect(first).toEqual(second);
    const magnitude = Math.sqrt(first.reduce((total, value) => total + value * value, 0));
    expect(magnitude).toBeCloseTo(1, 5);
  });

  it("hashes deterministically", () => {
    expect(hashText("recall")).toBe(hashText("recall"));
    expect(hashText("recall")).not.toBe(hashText("recalls"));
  });
});

// Finding L1. Everything the content script reports is page-controlled, and
// `name` carries the heaviest weight in the table, so a page that writes the
// terms you are likely to search into its own <title> used to win those
// searches inside your own library.
describe("page-controlled text does not buy rank", () => {
  it("does not let a stuffed title outrank a real one", async () => {
    const stuffed = await makeResource({
      id: "stuffed",
      name: `Free download ${"invoice template tax deadline receipt ".repeat(40)}`,
    });
    const genuine = await makeResource({ id: "genuine", name: "Invoice template" });

    const results = await searchMemory([stuffed, genuine], "invoice template");

    // Both contain the phrase, so both used to score the full weight of `name`
    // and the tie fell to whichever title sorted first.
    expect(results[0].resource.id).toBe("genuine");
    expect(results[0].lexicalScore).toBeGreaterThan(results[1].lexicalScore * 4);
  });

  it("ranks a record nobody reviewed below one that says the same thing", async () => {
    const reviewed = await makeResource({
      id: "reviewed",
      name: "Pandas groupby guide",
      tags: ["pandas"],
    });
    const quick = await makeResource({
      id: "quick",
      name: "Pandas groupby guide",
      tags: ["pandas"],
      reviewed: false,
    });

    const results = await searchMemory([quick, reviewed], "pandas groupby");
    expect(results.map((result) => result.resource.id)).toEqual(["reviewed", "quick"]);
    // Still findable — it is a page the user chose to keep.
    expect(results).toHaveLength(2);
  });

  it("leaves notes alone, the one field a page never writes", async () => {
    const short = await makeResource({ id: "short", notes: "redis pipelining" });
    const long = await makeResource({
      id: "long",
      notes: `redis pipelining. ${"and a longer write-up of what I worked out. ".repeat(60)}`,
    });

    const results = await searchMemory([short, long], "redis pipelining");
    expect(results).toHaveLength(2);
    expect(results[0].lexicalScore).toBe(results[1].lexicalScore);
  });
});
