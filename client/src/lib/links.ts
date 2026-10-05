import type { MemoryRelationship } from "@/types/memory";

/**
 * Hand-made links between saved pages.
 *
 * Relationships are stored with a source and a target, but they mean the same
 * thing read either way: if you say two pages belong together, that holds in
 * both directions. Everything here treats them as undirected, which is why
 * removing a link has to look for both orderings.
 */

export interface LinkDiff {
  added: string[];
  removed: string[];
}

/** What changed between the links a resource had and the ones it should have. */
export function diffLinks(current: Set<string>, next: Set<string>): LinkDiff {
  const added: string[] = [];
  const removed: string[] = [];

  for (const id of next) if (!current.has(id)) added.push(id);
  for (const id of current) if (!next.has(id)) removed.push(id);

  return { added, removed };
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
