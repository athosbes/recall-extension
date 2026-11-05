import type { Collection, MemoryResource } from "@/types/memory";
import { tokenize } from "@/lib/ai";

/**
 * Correlation between saved pages and the subjects running through them.
 *
 * This deliberately does not use the embedding vectors from `ai.ts`. Those are
 * a 128-dimension hashed bag of words, so cosine over them is dominated by
 * common words and hash collisions, and a score it produces cannot be
 * explained. Here the library itself is the corpus: terms are weighted by how
 * rare they are across everything you have saved (inverse document frequency),
 * which gives a sharper signal and — the part that actually creates value — a
 * reason you can read. "Related because you both mention indexeddb, migration"
 * is worth something; "similarity 0.71" is not.
 *
 * It costs one pass over the library per load and needs no model download. When
 * a real on-device embedder lands (see docs/local-ai.md) it should complement
 * this, not replace it: vectors catch wording that never overlaps, term overlap
 * supplies the explanation.
 */

// Short, high-frequency words carry no signal about subject matter. Both
// languages are here because a library will mix English and Portuguese pages.
const STOP_WORDS = new Set([
  // English
  "the",
  "and",
  "for",
  "are",
  "but",
  "not",
  "you",
  "all",
  "any",
  "can",
  "had",
  "her",
  "was",
  "one",
  "our",
  "out",
  "has",
  "him",
  "his",
  "how",
  "its",
  "new",
  "now",
  "old",
  "see",
  "two",
  "who",
  "boy",
  "did",
  "get",
  "use",
  "man",
  "way",
  "from",
  "they",
  "this",
  "that",
  "with",
  "have",
  "will",
  "your",
  "what",
  "when",
  "make",
  "like",
  "time",
  "just",
  "know",
  "take",
  "into",
  "than",
  "them",
  "only",
  "also",
  "back",
  "after",
  "other",
  "more",
  "then",
  "there",
  "these",
  "would",
  "about",
  "which",
  "their",
  "where",
  "being",
  "while",
  "should",
  "could",
  "docs",
  "doc",
  "page",
  "home",
  "index",
  "http",
  "https",
  "html",
  "www",
  "com",
  "org",
  "net",
  // Portuguese
  "que",
  "não",
  "com",
  "uma",
  "para",
  "por",
  "mais",
  "dos",
  "das",
  "como",
  "mas",
  "ele",
  "ela",
  "seu",
  "sua",
  "ser",
  "tem",
  "foi",
  "são",
  "pelo",
  "pela",
  "isso",
  "esse",
  "essa",
  "este",
  "esta",
  "você",
  "muito",
  "quando",
  "também",
  "sobre",
  "entre",
  "depois",
  "antes",
  "ainda",
  "porque",
  "assim",
  "cada",
  "pode",
  "fazer",
  "está",
  "estão",
  "havia",
  "sem",
  "nos",
  "nas",
  "aos",
  "até",
]);

/** How much each field contributes. Tags and concepts are curated, so they weigh more. */
const FIELD_WEIGHTS = {
  tags: 4,
  name: 3,
  concepts: 3,
  notes: 2,
  domain: 2,
  description: 1,
} as const;

export interface Corpus {
  /** resource id → term → weight */
  vectors: Map<string, Map<string, number>>;
  /** term → inverse document frequency */
  idf: Map<string, number>;
  /** term → how many resources contain it */
  documentFrequency: Map<string, number>;
  /**
   * Terms that appeared in a title, tag, note, concept or description — that
   * is, in what a page is about rather than only in the host it lives on.
   * "developer" from developer.chrome.com is not a subject; "chrome" is, as
   * soon as one page says so in its title.
   */
  contentTerms: Set<string>;
  size: number;
}

export interface RelatedResource {
  resource: MemoryResource;
  score: number;
  /** The shared terms that earned the score, strongest first. */
  sharedTerms: string[];
  /** True when you linked these yourself rather than Recall suggesting it. */
  confirmed: boolean;
}

export interface Topic {
  term: string;
  resourceIds: string[];
  size: number;
}

type DraftResource = Pick<MemoryResource, "name" | "description" | "notes" | "tags" | "concepts"> & {
  source?: { domain?: string };
};

function addTerms(target: Map<string, number>, text: string, weight: number) {
  for (const token of tokenize(text)) {
    if (token.length < 3 || STOP_WORDS.has(token) || /^\d+$/.test(token)) continue;
    target.set(token, (target.get(token) ?? 0) + weight);
  }
}

/** The weighted term bag for one resource, usable on an unsaved draft too. */
export function termsOf(resource: DraftResource): Map<string, number> {
  return describe(resource).terms;
}

/** The term bag plus the terms that came from the page's own content. */
function describe(resource: DraftResource) {
  const terms = new Map<string, number>();
  addTerms(terms, resource.name ?? "", FIELD_WEIGHTS.name);
  addTerms(terms, resource.description ?? "", FIELD_WEIGHTS.description);
  addTerms(terms, resource.notes ?? "", FIELD_WEIGHTS.notes);
  addTerms(terms, (resource.tags ?? []).join(" "), FIELD_WEIGHTS.tags);
  addTerms(terms, (resource.concepts ?? []).join(" "), FIELD_WEIGHTS.concepts);

  // Everything above describes the page. The domain is added after, so the
  // terms it contributes alone can be told apart.
  const contentTerms = new Set(terms.keys());
  addTerms(terms, (resource.source?.domain ?? "").replace(/\./g, " "), FIELD_WEIGHTS.domain);

  return { terms, contentTerms };
}

/**
 * Builds the corpus the whole subject layer is scored against.
 *
 * A record nobody reviewed gets a vector — it is still something the user
 * saved, so it can be related to and found — but it contributes no vocabulary:
 * no document frequency, no content terms, and it is not counted in `size`.
 *
 * That split is the durable half of the metadata-poisoning finding. Rank
 * hijacking lasts as long as the offending record does; this does not. Term
 * weights here come from how rare a term is across the library, and those
 * weights drive the tags and the collection that get suggested for every
 * *later* capture. One page saved in a single click, with a <meta keywords>
 * list of its choosing, could seed vocabulary that files unrelated pages into
 * a collection it picked, long after the page itself was forgotten. Evidence
 * about what a library is about should come from records a person has looked
 * at.
 */
export function buildCorpus(resources: MemoryResource[]): Corpus {
  const vectors = new Map<string, Map<string, number>>();
  const documentFrequency = new Map<string, number>();
  const contentTerms = new Set<string>();
  let counted = 0;

  for (const resource of resources) {
    const { terms, contentTerms: own } = describe(resource);
    vectors.set(resource.id, terms);
    if (resource.reviewed === false) continue;

    counted += 1;
    for (const term of terms.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
    for (const term of own) contentTerms.add(term);
  }

  const size = counted;
  const idf = new Map<string, number>();
  for (const [term, frequency] of documentFrequency) {
    // Smoothed, and floored at 0 so a term present in every resource adds nothing.
    idf.set(term, Math.max(0, Math.log((size + 1) / (frequency + 0.5))));
  }

  return { vectors, idf, documentFrequency, contentTerms, size };
}

function weighted(terms: Map<string, number>, idf: Map<string, number>) {
  const result = new Map<string, number>();
  for (const [term, weight] of terms) {
    const score = weight * (idf.get(term) ?? Math.log(2));
    if (score > 0) result.set(term, score);
  }
  return result;
}

function magnitude(vector: Map<string, number>) {
  let total = 0;
  for (const value of vector.values()) total += value * value;
  return Math.sqrt(total);
}

/**
 * Cosine similarity over IDF-weighted terms, plus the terms that drove it.
 */
export function similarity(
  a: Map<string, number>,
  b: Map<string, number>,
  idf: Map<string, number>,
  /** When given, only these terms may be named as the reason. Score is unaffected. */
  explainWith?: Set<string>,
): { score: number; sharedTerms: string[] } {
  const left = weighted(a, idf);
  const right = weighted(b, idf);
  const leftMagnitude = magnitude(left);
  const rightMagnitude = magnitude(right);
  if (leftMagnitude === 0 || rightMagnitude === 0) return { score: 0, sharedTerms: [] };

  const contributions: { term: string; value: number }[] = [];
  let dot = 0;

  // Iterate the smaller side; the intersection is what matters.
  const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left];
  for (const [term, value] of smaller) {
    const other = larger.get(term);
    if (other === undefined) continue;
    const contribution = value * other;
    dot += contribution;
    contributions.push({ term, value: contribution });
  }

  if (dot === 0) return { score: 0, sharedTerms: [] };

  contributions.sort((x, y) => y.value - x.value);
  const explainable = explainWith
    ? contributions.filter((entry) => explainWith.has(entry.term))
    : contributions;

  return {
    score: dot / (leftMagnitude * rightMagnitude),
    sharedTerms: explainable.slice(0, 4).map((entry) => entry.term),
  };
}

export interface RelatedOptions {
  limit?: number;
  /** Below this, a pair shares only incidental vocabulary. */
  threshold?: number;
  /** Ids you linked by hand; these rank first and are marked as confirmed. */
  confirmedIds?: Set<string>;
}

/** The saved pages most related to `target`, with the reason for each. */
export function relatedTo(
  target: MemoryResource,
  resources: MemoryResource[],
  corpus: Corpus,
  { limit = 3, threshold = 0.08, confirmedIds }: RelatedOptions = {},
): RelatedResource[] {
  const targetTerms = corpus.vectors.get(target.id) ?? termsOf(target);
  const results: RelatedResource[] = [];

  for (const candidate of resources) {
    if (candidate.id === target.id) continue;
    const candidateTerms = corpus.vectors.get(candidate.id);
    if (!candidateTerms) continue;

    const { score, sharedTerms } = similarity(targetTerms, candidateTerms, corpus.idf, corpus.contentTerms);
    const confirmed = confirmedIds?.has(candidate.id) ?? false;
    if (!confirmed && score < threshold) continue;

    results.push({ resource: candidate, score, sharedTerms, confirmed });
  }

  return results
    .sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.score - a.score)
    .slice(0, limit);
}

/**
 * Tags worth adding, taken from the pages this one most resembles.
 *
 * This is what keeps a library coherent over time: the fifth page you save
 * about a subject gets offered the vocabulary you chose for the first four,
 * instead of a fresh synonym nobody will search for.
 */
export function suggestTags(
  draft: DraftResource,
  resources: MemoryResource[],
  corpus: Corpus,
  { limit = 5, neighbours = 8 }: { limit?: number; neighbours?: number } = {},
): string[] {
  if (!resources.length) return [];

  const draftTerms = termsOf(draft);
  const existing = new Set((draft.tags ?? []).map((tag) => tag.toLowerCase()));

  const scored = resources
    .map((resource) => ({
      resource,
      score: similarity(draftTerms, corpus.vectors.get(resource.id) ?? new Map(), corpus.idf).score,
    }))
    .filter((entry) => entry.score > 0.05)
    .sort((a, b) => b.score - a.score)
    .slice(0, neighbours);

  const votes = new Map<string, number>();
  for (const { resource, score } of scored) {
    for (const tag of resource.tags) {
      const normalised = tag.toLowerCase();
      if (existing.has(normalised)) continue;
      votes.set(normalised, (votes.get(normalised) ?? 0) + score);
    }
  }

  return [...votes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([tag]) => tag);
}

/** The collection this draft most likely belongs to, by mean similarity to its members. */
export function suggestCollection(
  draft: DraftResource,
  resources: MemoryResource[],
  collections: Collection[],
  corpus: Corpus,
  { threshold = 0.1 }: { threshold?: number } = {},
): { collection: Collection; score: number } | undefined {
  const draftTerms = termsOf(draft);
  let best: { collection: Collection; score: number } | undefined;

  for (const collection of collections) {
    const members = resources.filter((resource) => resource.collectionIds.includes(collection.id));
    if (!members.length) continue;

    const total = members.reduce(
      (sum, member) =>
        sum + similarity(draftTerms, corpus.vectors.get(member.id) ?? new Map(), corpus.idf).score,
      0,
    );
    const score = total / members.length;
    if (score >= threshold && (!best || score > best.score)) best = { collection, score };
  }

  return best;
}

/**
 * The subjects that emerged from what you saved, rather than the tags you typed.
 *
 * Scored by `documentFrequency × idf`, which peaks for terms common enough to
 * group several pages but specific enough to mean something — so neither a word
 * used once nor one used everywhere becomes a topic.
 */
export function deriveTopics(
  resources: MemoryResource[],
  corpus: Corpus,
  { minMembers = 2, limit = 12 }: { minMembers?: number; limit?: number } = {},
): Topic[] {
  const scored: { topic: Topic; score: number }[] = [];

  for (const [term, frequency] of corpus.documentFrequency) {
    if (frequency < minMembers || frequency === corpus.size) continue;
    // A host name is not a subject. See Corpus.contentTerms.
    if (!corpus.contentTerms.has(term)) continue;

    const idf = corpus.idf.get(term) ?? 0;
    if (idf <= 0) continue;

    const resourceIds = resources
      .filter((resource) => corpus.vectors.get(resource.id)?.has(term))
      .map((resource) => resource.id);

    scored.push({ topic: { term, resourceIds, size: resourceIds.length }, score: frequency * idf });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.topic.term.localeCompare(b.topic.term))
    .slice(0, limit)
    .map((entry) => entry.topic);
}
