import { t } from "@/lib/i18n";
import type { MemoryRelationship, RelationshipType } from "@/types/memory";

/**
 * Hand-made links between saved pages.
 *
 * Relationships are stored with a source and a target, but they mean the same
 * thing read either way: if you say two pages belong together, that holds in
 * both directions. Everything here treats them as undirected, which is why
 * removing a link has to look for both orderings.
 */

/** The kind a link is when nobody said. Every link stored before F has it. */
export const DEFAULT_LINK_TYPE: RelationshipType = "related_to";

/**
 * What each link says, in the order the picker shows and in the browser's
 * language. A function rather than a constant because `t` has to be called
 * when the UI renders, not when this module is first imported — a constant
 * would freeze the strings before `chrome.i18n` is reachable in some contexts.
 */
export function linkTypeLabels(): Record<RelationshipType, string> {
  return {
    related_to: t("linkTypeRelatedTo"),
    alternative_to: t("linkTypeAlternativeTo"),
    used_with: t("linkTypeUsedWith"),
    solves: t("linkTypeSolves"),
    part_of: t("linkTypePartOf"),
  };
}

export interface LinkDiff {
  added: string[];
  removed: string[];
  /** Linked before and after, but saying something different now. */
  retyped: string[];
}

/**
 * What changed between the links a resource had and the ones it should have.
 *
 * Three lists rather than two, because a link can change without appearing or
 * disappearing: the four types beyond `related_to` were in the schema and
 * validated from the start, and the UI could only ever write the default — so
 * "this one is now an alternative to that one" is a change that the add/remove
 * pair had no way to express, and a diff that dropped and re-added the link to
 * express it would lose the row's own history.
 */
export function diffLinks(
  current: ReadonlyMap<string, RelationshipType>,
  next: ReadonlyMap<string, RelationshipType>,
): LinkDiff {
  const added: string[] = [];
  const removed: string[] = [];
  const retyped: string[] = [];

  for (const [id, type] of next) {
    if (!current.has(id)) added.push(id);
    else if (current.get(id) !== type) retyped.push(id);
  }
  for (const id of current.keys()) if (!next.has(id)) removed.push(id);

  return { added, removed, retyped };
}

/** Every stored relationship joining two resources, in either direction. */
export function relationshipsBetween(
  relationships: MemoryRelationship[],
  a: string,
  b: string,
): MemoryRelationship[] {
  return relationships.filter(
    (relationship) =>
      (relationship.sourceId === a && relationship.targetId === b) ||
      (relationship.sourceId === b && relationship.targetId === a),
  );
}

/**
 * What each of one resource's links says, by the id at the other end.
 *
 * Undirected like everything else here, so a link stored either way round is
 * found. When a pair somehow has two rows, the one made last wins: it is the
 * only tie-break that matches what the user did most recently.
 */
export function linkTypesFor(
  relationships: MemoryRelationship[],
  resourceId: string,
): Map<string, RelationshipType> {
  const types = new Map<string, RelationshipType>();
  const madeAt = new Map<string, string>();

  for (const relationship of relationships) {
    if (relationship.sourceId === relationship.targetId) continue;

    const other =
      relationship.sourceId === resourceId
        ? relationship.targetId
        : relationship.targetId === resourceId
          ? relationship.sourceId
          : undefined;
    if (!other) continue;

    const seen = madeAt.get(other);
    if (seen !== undefined && seen > relationship.createdAt) continue;
    madeAt.set(other, relationship.createdAt);
    types.set(other, relationship.type);
  }

  return types;
}

/** resource id → the ids it is linked to, in both directions. */
export function buildLinkIndex(relationships: MemoryRelationship[]): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();

  const connect = (from: string, to: string) => {
    const existing = index.get(from) ?? new Set<string>();
    existing.add(to);
    index.set(from, existing);
  };

  for (const relationship of relationships) {
    // A relationship pointing at itself would make a resource its own neighbour.
    if (relationship.sourceId === relationship.targetId) continue;
    connect(relationship.sourceId, relationship.targetId);
    connect(relationship.targetId, relationship.sourceId);
  }

  return index;
}
