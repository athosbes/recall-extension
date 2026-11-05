import type { MemoryResource, SearchResult } from "@/types/memory";
import { cosineSimilarity, embedText, tokenize } from "@/lib/ai";

/**
 * Field weights. Search used to look only at `name` and `description`, so a
 * page you had tagged or annotated was unfindable by that tag or annotation.
 */
const WEIGHTS = {
  name: 10,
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
 * `notes` and `url` are exempt. Notes are the one field a page never writes,
 * and someone who keeps long notes should not be punished for it.
 */
const TYPICAL_LENGTH: Record<Field, number> = {
  name: 140,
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
 * Ranks resources against a query. Lexical matching leads; the stored embedding
 * only separates results that score alike, because the default embedder is a
 * hashed bag of words with no real semantics behind it.
 *
 * Embeddings are read from the resource, never computed here — they are written
 * once at save time by `putResource`.
 */
export async function searchMemory(resources: MemoryResource[], rawQuery: string): Promise<SearchResult[]> {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const terms = tokenize(query);
  const queryVector = await embedText(query);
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

    const semanticScore = resource.embedding?.length
      ? cosineSimilarity(queryVector, resource.embedding) * 2
      : 0;

    const score = lexicalScore + semanticScore;
    if (score < 1) continue;

    results.push({ resource, score, lexicalScore, semanticScore, matchedFields });
  }

  return results.sort((a, b) => b.score - a.score || a.resource.name.localeCompare(b.resource.name));
}
