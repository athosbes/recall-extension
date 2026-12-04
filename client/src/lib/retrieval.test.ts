import { describe, expect, it } from "vitest";
import { searchMemory } from "./retrieval";
import { embedText, embeddingInputOf, hashText } from "./ai";
import { repository } from "./memory";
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
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  // No vector on the row: they live in their own store now, and a search loads
  // the ones it needs through the loader it is given. See lib/memory.ts.
  return base;
}

/** Stands in for the repository's loader, embedding on demand. */
async function vectorsFor(resources: MemoryResource[]): Promise<Map<string, number[]>> {
  const vectors = new Map<string, number[]>();
  for (const resource of resources) {
    vectors.set(resource.id, await embedText(embeddingInputOf(resource)));
  }
  return vectors;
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

  it("ranks on words alone when no vectors are on offer", async () => {
    // A resource with no stored vector must still be searchable lexically; the
    // semantic component simply contributes nothing.
    const results = await searchMemory([await makeResource({ id: "a", name: "Redis caching" })], "redis");
    expect(results).toHaveLength(1);
    expect(results[0].semanticScore).toBe(0);
  });

  it("asks for the vectors of the records that matched, and no others", async () => {
    const resources = [
      await makeResource({ id: "a", name: "Redis caching" }),
      await makeResource({ id: "b", name: "Something else entirely" }),
    ];

    const asked: string[][] = [];
    const results = await searchMemory(resources, "redis", async (ids) => {
      asked.push(ids);
      return vectorsFor(resources.filter((resource) => ids.includes(resource.id)));
    });

    // The reason the loader exists: one lookup, for the one candidate, instead
    // of a cosine against every vector in the library on every keystroke.
    expect(asked).toEqual([["a"]]);
    expect(results[0].semanticScore).toBeGreaterThan(0);
    expect(results[0].score).toBeGreaterThan(results[0].lexicalScore);
  });

  it("does not let a vector alone put a record in the results", async () => {
    // It could before, and in a 128-bucket hash of a bag of words that is a
    // collision rather than a discovery.
    const resources = [await makeResource({ id: "a", name: "Redis caching" })];
    const results = await searchMemory(resources, "kubernetes", () => vectorsFor(resources));
    expect(results).toEqual([]);
  });

  it("reads its vectors through the repository", async () => {
    // The wiring the dashboard uses, exercised once: an empty ask must not
    // reach the store at all.
    await expect(repository.getEmbeddings([])).resolves.toEqual(new Map());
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

    // With the loader, as the dashboard runs it: the penalty cuts the stuffed
    // title to roughly what one term in it is worth, and the vector is what
    // keeps the record in the results at all rather than what ranks it.
    const results = await searchMemory([stuffed, genuine], "invoice template", () =>
      vectorsFor([stuffed, genuine]),
    );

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

// The field the product is named after, finally searchable. It is the only text
// in a record that is neither the page's words nor a label: the sentence someone
// wrote about when they would want the page back.
describe("the cue field in search", () => {
  it("finds a page by the reason it was kept, with nothing else matching", async () => {
    const kept = await makeResource({
      id: "res_kept",
      name: "Row-level locking",
      description: "SELECT … FOR UPDATE and friends",
      whenToRemember: ["next time two jobs fight over the same row"],
    });

    const [top] = await searchMemory([kept], "two jobs fight over the same row");
    expect(top?.resource.id).toBe("res_kept");
    expect(top?.matchedFields).toContain("whenToRemember");
  });

  it("outranks a page that only matches on its tags or description", async () => {
    const cued = await makeResource({
      id: "res_cued",
      name: "Row-level locking",
      whenToRemember: ["deadlocks in the nightly job"],
    });
    const tagged = await makeResource({
      id: "res_tagged",
      name: "Postgres manual",
      tags: ["deadlocks"],
      description: "Everything about deadlocks in the nightly job",
    });

    const results = await searchMemory([tagged, cued], "deadlocks in the nightly job");
    expect(results[0]?.resource.id).toBe("res_cued");
  });

  // Exempt from the length cap, for the same reason notes are: a page never
  // writes this field, so there is no stuffed version of it to defend against.
  it("is not diluted by being long", async () => {
    const short = await makeResource({ id: "res_short", whenToRemember: ["postgres indexes"] });
    const long = await makeResource({
      id: "res_long",
      whenToRemember: ["postgres indexes", "x".repeat(600)],
    });

    const [a, b] = await Promise.all([
      searchMemory([short], "postgres indexes"),
      searchMemory([long], "postgres indexes"),
    ]);
    expect(b[0].score).toBeCloseTo(a[0].score, 10);
  });

  // The unreviewed discount applies to what a page claims about itself. This
  // field is typed by the person saving, so a one-click save that was never
  // opened has nothing in it to discount.
  it("counts in full on a record nobody has reviewed", async () => {
    const reviewed = await makeResource({
      id: "res_reviewed",
      whenToRemember: ["rebuilding the search index"],
      reviewed: true,
    });
    const unreviewed = await makeResource({
      id: "res_unreviewed",
      whenToRemember: ["rebuilding the search index"],
      reviewed: false,
    });

    const [a, b] = await Promise.all([
      searchMemory([reviewed], "rebuilding the search index"),
      searchMemory([unreviewed], "rebuilding the search index"),
    ]);
    expect(b[0].score).toBeCloseTo(a[0].score, 10);
  });

  it("is quiet when it is empty, which is every record saved before it existed", async () => {
    const old = await makeResource({ id: "res_old", name: "Playwright", whenToRemember: [] });
    expect(await searchMemory([old], "anything else")).toEqual([]);
  });
});

// The text of the page, which is the field this increment exists for: the
// paragraph someone remembers is rarely in the title, the tags or the notes.
//
// It reaches the ranking through a scanner rather than a field, because the
// body is read to find out *whether* a record matches — so there are no ids to
// ask with, and `scanPageText` walks the store scoring each body in place. The
// double below is that walk over a plain map.
describe("the text of the page in search", () => {
  const BODIES = new Map<string, string>();

  /** The repository's scanner over a map, so these tests need no database. */
  const scanner = (bodies: Map<string, string>) => async (score: (text: string) => number) => {
    const matches = new Map<string, number>();
    for (const [id, text] of bodies) {
      const value = score(text);
      if (value > 0) matches.set(id, value);
    }
    return matches;
  };

  const PIPELINING =
    "Pipelining batches commands so that the round trip to the server is paid once rather than once per command.";

  it("finds a page by a paragraph none of its fields mention", async () => {
    const resource = await makeResource({ id: "res_redis", name: "Redis docs" });
    BODIES.set("res_redis", PIPELINING);

    // Nothing in the row says "batches commands": without the body this query
    // returns nothing at all, which is the whole claim of the feature.
    expect(await searchMemory([resource], "batches commands")).toEqual([]);

    const results = await searchMemory([resource], "batches commands", undefined, scanner(BODIES));
    expect(results).toHaveLength(1);
    expect(results[0].matchedFields).toEqual(["pageText"]);
  });

  it("ranks a body match below a title match", async () => {
    const titled = await makeResource({ id: "titled", name: "Pipelining in Redis" });
    const bodied = await makeResource({ id: "bodied", name: "Some other page" });

    const results = await searchMemory(
      [bodied, titled],
      "pipelining",
      undefined,
      scanner(new Map([["bodied", PIPELINING]])),
    );

    expect(results.map((result) => result.resource.id)).toEqual(["titled", "bodied"]);
  });

  it("adds to a record the fields already matched", async () => {
    const resource = await makeResource({ id: "both", name: "Pipelining in Redis" });

    const [withoutBody] = await searchMemory([resource], "pipelining");
    const [withBody] = await searchMemory(
      [resource],
      "pipelining",
      undefined,
      scanner(new Map([["both", PIPELINING]])),
    );

    expect(withBody.score).toBeGreaterThan(withoutBody.score);
    expect(withBody.matchedFields).toEqual(["name", "pageText"]);
  });

  // Partial credit is right for a title, where one word is a fair fraction of
  // the text. In twenty thousand characters it would mean almost everything
  // matches almost every query, and a list where everything appears ranks
  // nothing.
  it("wants the whole query, or every term of it, and not one word in twenty thousand", async () => {
    const resource = await makeResource({ id: "res_body", name: "Nothing in the title" });
    const bodies = new Map([["res_body", PIPELINING]]);

    // "commands" is in there; "sharding" is not.
    expect(await searchMemory([resource], "commands sharding", undefined, scanner(bodies))).toEqual([]);
    // Both terms are, in different sentences: a weak match rather than none.
    const results = await searchMemory([resource], "commands server", undefined, scanner(bodies));
    expect(results).toHaveLength(1);
  });

  // In a page body "css" is in every page that mentions a stylesheet, so a
  // short query would match the store and rank it. It also keeps the walk off
  // the early keystrokes of every query, which is most of them.
  it("does not look at a body for a query of three characters", async () => {
    const resource = await makeResource({ id: "res_body", name: "Nothing in the title" });
    const bodies = new Map([["res_body", "A note about CSS and the cascade."]]);

    let walked = false;
    const watched = async (score: (text: string) => number) => {
      walked = true;
      return scanner(bodies)(score);
    };

    expect(await searchMemory([resource], "css", undefined, watched)).toEqual([]);
    expect(walked).toBe(false);
  });

  // The field the unreviewed discount was written for: a one-click save stores
  // the body of a page nobody looked at.
  it("counts for less on a record nobody has seen", async () => {
    const reviewed = await makeResource({ id: "seen", name: "A page", reviewed: true });
    const unreviewed = await makeResource({ id: "unseen", name: "A page", reviewed: false });

    const [seen] = await searchMemory(
      [reviewed],
      "batches commands",
      undefined,
      scanner(new Map([["seen", PIPELINING]])),
    );
    const unseen = await searchMemory(
      [unreviewed],
      "batches commands",
      undefined,
      scanner(new Map([["unseen", PIPELINING]])),
    );

    expect(seen.score).toBeGreaterThan(0);
    // 0.4 of a weight of 2 is below the threshold every result has to clear,
    // so a page nobody looked at does not surface on its body alone.
    expect(unseen).toEqual([]);
  });

  // The ids are the same by construction today — a delete removes both. Relying
  // on that rather than checking it is how a deleted record comes back as a
  // search hit.
  it("cannot put a record on screen that is no longer in the library", async () => {
    const resource = await makeResource({ id: "present", name: "Still here" });

    const results = await searchMemory(
      [resource],
      "batches commands",
      undefined,
      scanner(new Map([["deleted_long_ago", PIPELINING]])),
    );

    expect(results).toEqual([]);
  });
});
