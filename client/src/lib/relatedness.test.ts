import { describe, expect, it } from "vitest";
import { buildCorpus, deriveTopics, relatedTo, suggestCollection, suggestTags, termsOf } from "./relatedness";
import type { Collection, MemoryResource } from "@/types/memory";

function makeResource(overrides: Partial<MemoryResource> & { id: string }): MemoryResource {
  const now = new Date().toISOString();
  return {
    name: "",
    type: "page",
    url: "https://example.com",
    normalizedUrl: "example.com/",
    description: "",
    whenToRemember: [],
    concepts: [],
    tags: [],
    collectionIds: [],
    notes: "",
    source: { title: "", url: "https://example.com", domain: "example.com", savedAt: now },
    feedback: { useful: 0, veryUseful: 0, notUseful: 0 },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const library = [
  makeResource({
    id: "idb-1",
    name: "Working with IndexedDB transactions",
    tags: ["indexeddb", "storage"],
    notes: "versionchange transactions stay open across request callbacks",
  }),
  makeResource({
    id: "idb-2",
    name: "IndexedDB schema migrations",
    tags: ["indexeddb", "migration"],
    description: "How to rebuild an object store without losing records",
  }),
  makeResource({
    id: "css-1",
    name: "Flexbox gap support",
    tags: ["css", "layout"],
    description: "Browser support for gap in flex containers",
  }),
  makeResource({
    id: "pasta",
    name: "Slow roasted tomato pasta",
    tags: ["recipe", "dinner"],
    description: "Tomatoes, garlic, olive oil, two hours in the oven",
  }),
];

describe("termsOf", () => {
  it("drops stop words, digits and very short tokens", () => {
    const terms = termsOf({
      name: "the 2024 way to do it",
      description: "",
      notes: "",
      tags: [],
      concepts: [],
    });
    for (const dropped of ["the", "way", "to", "do", "it", "2024"]) {
      expect(terms.has(dropped)).toBe(false);
    }
  });

  it("weighs a curated tag above a word buried in the description", () => {
    const terms = termsOf({
      name: "",
      description: "kubernetes",
      notes: "",
      tags: ["postgres"],
      concepts: [],
    });
    expect(terms.get("postgres")!).toBeGreaterThan(terms.get("kubernetes")!);
  });
});

describe("relatedTo", () => {
  const corpus = buildCorpus(library);

  it("links two pages on the same subject and explains why", () => {
    const related = relatedTo(library[0], library, corpus);
    expect(related[0].resource.id).toBe("idb-2");
    expect(related[0].sharedTerms).toContain("indexeddb");
  });

  it("does not link pages with nothing in common", () => {
    const related = relatedTo(library[3], library, corpus);
    expect(related.map((entry) => entry.resource.id)).not.toContain("idb-1");
  });

  it("never returns the resource itself", () => {
    const related = relatedTo(library[0], library, corpus);
    expect(related.map((entry) => entry.resource.id)).not.toContain("idb-1");
  });

  it("puts a link you made by hand ahead of a stronger suggestion", () => {
    const related = relatedTo(library[0], library, corpus, {
      confirmedIds: new Set(["pasta"]),
    });
    expect(related[0].resource.id).toBe("pasta");
    expect(related[0].confirmed).toBe(true);
    // The suggestion is still there, just ranked below it.
    expect(related.map((entry) => entry.resource.id)).toContain("idb-2");
  });

  it("honours the limit", () => {
    expect(relatedTo(library[0], library, corpus, { limit: 1 })).toHaveLength(1);
  });
});

describe("suggestTags", () => {
  it("offers the vocabulary already used for the same subject", () => {
    const corpus = buildCorpus(library);
    const suggestions = suggestTags(
      {
        name: "Deleting an IndexedDB object store",
        description: "",
        notes: "",
        tags: [],
        concepts: [],
      },
      library,
      corpus,
    );
    expect(suggestions).toContain("indexeddb");
  });

  it("never repeats a tag the draft already has", () => {
    const corpus = buildCorpus(library);
    const suggestions = suggestTags(
      {
        name: "IndexedDB migrations again",
        description: "",
        notes: "",
        tags: ["indexeddb"],
        concepts: [],
      },
      library,
      corpus,
    );
    expect(suggestions).not.toContain("indexeddb");
  });

  it("suggests nothing against an empty library", () => {
    expect(
      suggestTags(
        { name: "Anything", description: "", notes: "", tags: [], concepts: [] },
        [],
        buildCorpus([]),
      ),
    ).toEqual([]);
  });

  it("suggests nothing for a draft unlike everything saved", () => {
    const corpus = buildCorpus(library);
    const suggestions = suggestTags(
      { name: "Xylophone repair in Reykjavik", description: "", notes: "", tags: [], concepts: [] },
      library,
      corpus,
    );
    expect(suggestions).toEqual([]);
  });
});

describe("suggestCollection", () => {
  const collections: Collection[] = [
    { id: "col-db", name: "Databases", order: 0, createdAt: new Date().toISOString() },
    { id: "col-food", name: "Cooking", order: 1, createdAt: new Date().toISOString() },
  ];
  const assigned = library.map((resource) =>
    resource.id.startsWith("idb")
      ? { ...resource, collectionIds: ["col-db"] }
      : resource.id === "pasta"
        ? { ...resource, collectionIds: ["col-food"] }
        : resource,
  );

  it("picks the collection whose members the draft resembles", () => {
    const corpus = buildCorpus(assigned);
    const suggestion = suggestCollection(
      { name: "IndexedDB index cursors", description: "", notes: "", tags: ["indexeddb"], concepts: [] },
      assigned,
      collections,
      corpus,
    );
    expect(suggestion?.collection.id).toBe("col-db");
  });

  it("stays quiet when nothing is a good fit", () => {
    const corpus = buildCorpus(assigned);
    const suggestion = suggestCollection(
      { name: "Bicycle chain maintenance", description: "", notes: "", tags: [], concepts: [] },
      assigned,
      collections,
      corpus,
    );
    expect(suggestion).toBeUndefined();
  });
});

describe("deriveTopics", () => {
  it("surfaces a subject shared by several pages", () => {
    const corpus = buildCorpus(library);
    const topics = deriveTopics(library, corpus);
    const indexeddb = topics.find((topic) => topic.term === "indexeddb");
    expect(indexeddb).toBeDefined();
    expect(indexeddb!.size).toBe(2);
    expect(indexeddb!.resourceIds).toEqual(["idb-1", "idb-2"]);
  });

  it("ignores a word that appears in only one page", () => {
    const corpus = buildCorpus(library);
    const topics = deriveTopics(library, corpus);
    expect(topics.map((topic) => topic.term)).not.toContain("flexbox");
  });

  it("ignores a word shared by every page", () => {
    const everywhere = library.map((resource) => ({ ...resource, notes: "ubiquitous" }));
    const corpus = buildCorpus(everywhere);
    const topics = deriveTopics(everywhere, corpus);
    expect(topics.map((topic) => topic.term)).not.toContain("ubiquitous");
  });

  it("returns nothing for an empty library", () => {
    expect(deriveTopics([], buildCorpus([]))).toEqual([]);
  });

  it("does not mistake a host name for a subject", () => {
    // Several pages on developer.chrome.com share "developer" through their
    // domain alone. Where they live is not what they are about.
    const hosted = [
      makeResource({
        id: "sw",
        name: "Service workers",
        url: "https://developer.chrome.com/docs/sw",
        source: {
          title: "",
          url: "https://developer.chrome.com/docs/sw",
          domain: "developer.chrome.com",
          savedAt: "",
        },
        tags: ["chrome"],
      }),
      makeResource({
        id: "perms",
        name: "Chrome permissions",
        url: "https://developer.chrome.com/docs/permissions",
        source: {
          title: "",
          url: "https://developer.chrome.com/docs/permissions",
          domain: "developer.chrome.com",
          savedAt: "",
        },
        tags: ["chrome"],
      }),
      // A third, unrelated page: without it "chrome" would sit in every
      // resource, and a term shared by the whole library is no subject either.
      makeResource({ id: "pasta", name: "Tomato pasta", tags: ["recipe"] }),
    ];
    const corpus = buildCorpus(hosted);
    const terms = deriveTopics(hosted, corpus).map((entry) => entry.term);

    expect(terms).not.toContain("developer");
    // "chrome" reaches the content through a tag and a title, so it stays.
    expect(terms).toContain("chrome");
  });
});

describe("explaining a correlation", () => {
  it("gives the reason from the content, not from the shared host", () => {
    const sameHost = [
      makeResource({
        id: "one",
        name: "IndexedDB cursors",
        url: "https://example.com/a",
        source: { title: "", url: "https://example.com/a", domain: "example.com", savedAt: "" },
        tags: ["indexeddb"],
      }),
      makeResource({
        id: "two",
        name: "IndexedDB transactions",
        url: "https://example.com/b",
        source: { title: "", url: "https://example.com/b", domain: "example.com", savedAt: "" },
        tags: ["indexeddb"],
      }),
    ];
    const corpus = buildCorpus(sameHost);
    const related = relatedTo(sameHost[0], sameHost, corpus);

    expect(related[0].sharedTerms).toContain("indexeddb");
    expect(related[0].sharedTerms).not.toContain("example");
  });
});

// The durable half of finding L1: terms from a saved page are weighted by how
// rare they are across the library, and those weights drive the tags and the
// collection suggested for every later capture. A page saved in one click, with
// a <meta keywords> list of its choosing, could steer that long after it was
// forgotten.
describe("a record nobody reviewed steers nothing", () => {
  const planted = makeResource({
    id: "planted",
    name: "Crypto airdrop wallet guide",
    tags: ["airdrop", "wallet"],
    concepts: ["airdrop eligibility"],
    reviewed: false,
  });

  it("contributes no vocabulary to the corpus", () => {
    const corpus = buildCorpus([...library, planted]);
    expect(corpus.documentFrequency.get("airdrop")).toBeUndefined();
    expect(corpus.contentTerms.has("airdrop")).toBe(false);
    expect(corpus.size).toBe(library.length);
  });

  it("leaves the weights of everything else exactly as they were", () => {
    const before = buildCorpus(library);
    const after = buildCorpus([...library, planted]);
    expect(after.idf.get("indexeddb")).toBe(before.idf.get("indexeddb"));
    expect(after.documentFrequency.get("indexeddb")).toBe(before.documentFrequency.get("indexeddb"));
  });

  it("is still a page you saved, so it keeps its own terms and can be related", () => {
    const corpus = buildCorpus([...library, planted]);
    expect(corpus.vectors.get("planted")?.has("airdrop")).toBe(true);

    const near = makeResource({ id: "near", name: "Crypto wallet recovery", reviewed: false });
    const withNear = buildCorpus([...library, planted, near]);
    const related = relatedTo(near, [...library, planted, near], withNear);
    expect(related.map((item) => item.resource.id)).toContain("planted");
  });
});
