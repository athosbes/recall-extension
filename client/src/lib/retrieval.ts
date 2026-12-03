import type { MemoryResource, SearchResult } from "@/types/memory";
import { cosineSimilarity, embedText, tokenize } from "@/lib/ai";

/**
 * Field weights. Search used to look only at `name` and `description`, so a
 * page you had tagged or annotated was unfindable by that tag or annotation.
 */
const WEIGHTS = {
  name: 10,
  // Just under the title, and above every label. It is the only text in a
  // record that is neither the page's words nor a category: the sentence
  // someone wrote about when they would want the page back. If this field
  // matches a query, it is almost by definition the right record.
  whenToRemember: 8,
  tags: 7,
  concepts: 5,
  description: 4,
  notes: 4,
  url: 3,
} as const;

type Field = keyof typeof WEIGHTS;

/**
 * How long a field of this kind is when someone wrote it for a person to read.
 *
 * A field at or under its figure is scored as before. Past it, the match is
 * worth proportionally less, and that is the whole defence against a stuffed
 * title: `name` carries the heaviest weight in the table, a match anywhere in
 * it used to be worth all of that weight, and the text is supplied by the page.
 * Put four hundred likely search terms in a <title> and the page wins every one
 * of those searches inside the user's own library. Dividing by the excess costs
 * honest records nothing — a real title is nowhere near 140 characters — and
 * makes the stuffed one worth about what a single term in it should be.
 *
 * `notes`, `whenToRemember` and `url` are exempt. The first two are the fields
 * a page never writes, and nobody stuffs their own note or their own reason for
 * keeping something.
 */
const TYPICAL_LENGTH: Record<Field, number> = {
  name: 140,
  whenToRemember: Number.POSITIVE_INFINITY,
  tags: 200,
  concepts: 300,
  description: 400,
  notes: Number.POSITIVE_INFINITY,
  url: Number.POSITIVE_INFINITY,
};

/** The fields a page fills in by itself. */
const PAGE_FIELDS = new Set<Field>(["name", "description", "concepts", "tags"]);

/**
 * What a page-supplied field is worth on a record nobody has looked at.
 *
 * A one-click save and a context-menu save write the page's own title,
 * description and tags with no human in between (see `reviewed` on
 * MemoryResource). Those records stay searchable — they are things the user
 * chose to keep — but they do not get to outrank a record whose text someone
 * actually read. Opening such an entry and pressing Save in the edit dialog is
 * all it takes to lift this.
 */
const UNREVIEWED_WEIGHT = 0.4;

function fieldText(resource: MemoryResource, field: Field): string {
  switch (field) {
    case "name":
      return resource.name;
    case "tags":
      return resource.tags.join(" ");
    case "concepts":
      return resource.concepts.join(" ");
    case "whenToRemember":
      return resource.whenToRemember.join(" ");
    case "description":
      return resource.description;
    case "notes":
      return resource.notes;
    case "url":
      // Without the scheme: it is in the key now, and "https" is not a term
      // anybody is searching their library for.
      return `${resource.normalizedUrl.replace(/^https?:\/\//, "")} ${resource.source?.domain ?? ""}`;
  }
}

function scoreField(haystack: string, query: string, terms: string[], typical: number): number {
  if (!haystack) return 0;
  const lower = haystack.toLowerCase();

  const raw = lower.includes(query)
    ? 1
    : terms.length === 0
      ? 0
      : (terms.filter((term) => lower.includes(term)).length / terms.length) * 0.6;
  if (raw === 0) return 0;

  const excess = Number.isFinite(typical) ? typical / Math.max(typical, haystack.length) : 1;
  return raw * excess;
}

/**
 * Where the vectors come from.
 *
 * Passed in rather than imported, so this module stays a function of its
 * arguments and so the caller decides what a lookup costs. Omit it and search
 * is purely lexical, which is what the tests use.
 */
export type EmbeddingLoader = (ids: string[]) => Promise<Map<string, number[]>>;

/**
 * Ranks resources against a query. Lexical matching decides what matches; the
 * stored embedding only separates results that score alike, because the default
 * embedder is a hashed bag of words with no real semantics behind it.
 *
 * Vectors are loaded for the records that matched on words, and for no others —
 * they used to be carried on every row and scored against the whole library on
 * every keystroke. The one behaviour that changes with them: a record with *no*
 * lexical match could previously reach the results on its vector alone, and in
 * a 128-bucket hash of a bag of words that is a collision rather than a
 * discovery. Anything that matched a field is still ranked on the total, so a
 * weak match the vector lifts over the bar is still lifted over it.
 */
export async function searchMemory(
  resources: MemoryResource[],
  rawQuery: string,
  loadEmbeddings?: EmbeddingLoader,
): Promise<SearchResult[]> {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const terms = tokenize(query);
  const results: SearchResult[] = [];

  for (const resource of resources) {
    let lexicalScore = 0;
    const matchedFields: string[] = [];

    const unreviewed = resource.reviewed === false;

    for (const field of Object.keys(WEIGHTS) as Field[]) {
      const score = scoreField(fieldText(resource, field), query, terms, TYPICAL_LENGTH[field]);
      if (score > 0) {
        const trust = unreviewed && PAGE_FIELDS.has(field) ? UNREVIEWED_WEIGHT : 1;
        lexicalScore += score * WEIGHTS[field] * trust;
        matchedFields.push(field);
      }
    }

    // Anything with a signal is a candidate. The bar is applied below, after
    // the vector has had its say, because that is where it was applied before
    // the vectors moved out of the row.
    if (lexicalScore <= 0) continue;

    results.push({ resource, score: lexicalScore, lexicalScore, semanticScore: 0, matchedFields });
  }

  const ranked = loadEmbeddings ? await scoreSemantically(results, query, loadEmbeddings) : results;
  return ranked
    .filter((result) => result.score >= 1)
    .sort((a, b) => b.score - a.score || a.resource.name.localeCompare(b.resource.name));
}

/** Adds the tie-breaking vector score to results that already matched. */
async function scoreSemantically(
  results: SearchResult[],
  query: string,
  loadEmbeddings: EmbeddingLoader,
): Promise<SearchResult[]> {
  if (!results.length) return results;

  const vectors = await loadEmbeddings(results.map((result) => result.resource.id));
  if (!vectors.size) return results;

  // After the lookup, so a query that matched nothing embeds nothing.
  const queryVector = await embedText(query);

  return results.map((result) => {
    const vector = vectors.get(result.resource.id);
    if (!vector?.length) return result;
    const semanticScore = cosineSimilarity(queryVector, vector) * 2;
    return { ...result, semanticScore, score: result.lexicalScore + semanticScore };
  });
}
