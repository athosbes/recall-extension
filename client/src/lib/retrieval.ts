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
 * What a match in the page's own body is worth: half of a note, a fifth of the
 * title.
 *
 * It is not in `WEIGHTS` because it is not a field of a resource — the text
 * lives in a store of its own and is never loaded onto the row (see
 * `lib/memory.ts`), so `fieldText` has nothing to return for it. The figure
 * states the claim: the body is where the paragraph you remember might be, and
 * also where a page keeps four hundred words you never read. A hit there is
 * real and it is weak.
 *
 * It is also deliberately *not* length-normalised, which is where this departs
 * from the plan. `TYPICAL_LENGTH` asks "is this field longer than a person
 * would write?" and answers by dividing the match down. A page body is fifty
 * times longer than that by definition, so the rule would score every honest
 * match at a fortieth of its weight — under the threshold, invisible, a field
 * that cost 20 KB a record and could never surface anything. What takes its
 * place is `scorePageText` below: the query has to appear whole, or every one
 * of its terms has to, rather than earning partial credit for one word in
 * twenty thousand.
 */
const PAGE_TEXT_WEIGHT = 2;

/**
 * Shortest query that gets to look at a page body.
 *
 * In twenty thousand characters, "css" is in nearly every page that mentions a
 * stylesheet and "a" is in all of them — a short query would match the whole
 * store and rank it, which is noise rather than recall. Two or three letters
 * are what the title, the tags and the cue are for; the body is for the phrase
 * someone half-remembers. It also keeps the scan off the first keystrokes of
 * every query, which is most of them.
 */
const MIN_PAGE_TEXT_QUERY = 4;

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
 * How the stored page bodies are consulted: by handing over a scorer, not by
 * asking for text.
 *
 * Inverted compared with `EmbeddingLoader`, and it has to be. A vector is
 * loaded for a record that already matched, so the ids come first. The body is
 * read to find out *whether* a record matches, so there are no ids to ask with
 * — the store walks itself and scores each body in place. Nothing here ever
 * holds a page's text, and the store holds one at a time: see `scanPageText`.
 */
export type PageTextScanner = (score: (text: string) => number) => Promise<Map<string, number>>;

/**
 * What a page body is worth for this query, between 0 and 1.
 *
 * All or nothing, unlike `scoreField`: the whole query as a phrase is worth
 * full marks, every term of it present anywhere is worth a weak match, and one
 * term out of three is worth nothing. The partial credit `scoreField` gives is
 * right for a title, where a word is a fair fraction of the text; in a page
 * body it would mean that almost everything matches almost every query, and a
 * result list where everything appears ranks nothing.
 */
function scorePageText(text: string, query: string, terms: string[]): number {
  if (query.length < MIN_PAGE_TEXT_QUERY) return 0;
  const lower = text.toLowerCase();
  if (lower.includes(query)) return 1;
  if (!terms.length) return 0;
  return terms.every((term) => lower.includes(term)) ? 0.6 : 0;
}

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
 *
 * The page's own text, when it was stored, is consulted through `scanPageText`
 * and can add a record the fields missed entirely — that is what it is for.
 * Omit that argument and search reads the row and nothing else, which is what
 * happens when the setting has never been turned on.
 */
export async function searchMemory(
  resources: MemoryResource[],
  rawQuery: string,
  loadEmbeddings?: EmbeddingLoader,
  scanPageText?: PageTextScanner,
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

  // Before the vectors, because this adds candidates and the vector score only
  // separates candidates that are already there.
  const matched = scanPageText
    ? await addPageTextMatches(resources, results, query, terms, scanPageText)
    : results;

  const ranked = loadEmbeddings ? await scoreSemantically(matched, query, loadEmbeddings) : matched;
  return ranked
    .filter((result) => result.score >= 1)
    .sort((a, b) => b.score - a.score || a.resource.name.localeCompare(b.resource.name));
}

/**
 * Adds what the stored page bodies matched — including records nothing else
 * matched, which is the whole point of the field.
 *
 * It walks `resources` rather than the scan's own keys, so a page body left in
 * the store by a record that is no longer in the library cannot put a result on
 * screen. The ids are the same by construction today; relying on that rather
 * than checking it is how a deleted record comes back as a search hit.
 *
 * The unreviewed discount applies here as it does to every other field the page
 * wrote — and this is the field it was written for: a one-click save stores the
 * body of a page nobody looked at.
 */
async function addPageTextMatches(
  resources: MemoryResource[],
  results: SearchResult[],
  query: string,
  terms: string[],
  scan: PageTextScanner,
): Promise<SearchResult[]> {
  if (query.length < MIN_PAGE_TEXT_QUERY) return results;

  const matches = await scan((text) => scorePageText(text, query, terms));
  if (!matches.size) return results;

  const byId = new Map(results.map((result) => [result.resource.id, result]));
  const merged = [...results];

  for (const resource of resources) {
    const raw = matches.get(resource.id);
    if (!raw) continue;

    const trust = resource.reviewed === false ? UNREVIEWED_WEIGHT : 1;
    const score = raw * PAGE_TEXT_WEIGHT * trust;
    const found = byId.get(resource.id);

    // Mutated rather than rebuilt: these objects were made a few lines above in
    // `searchMemory` and nothing outside this call has seen them yet.
    if (found) {
      found.lexicalScore += score;
      found.score += score;
      found.matchedFields.push("pageText");
    } else {
      merged.push({ resource, score, lexicalScore: score, semanticScore: 0, matchedFields: ["pageText"] });
    }
  }

  return merged;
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
