import { describe, expect, it } from "vitest";
import { buildLinkIndex, diffLinks, relationshipsBetween } from "./links";
import type { MemoryRelationship } from "@/types/memory";

const relationship = (id: string, sourceId: string, targetId: string): MemoryRelationship => ({
  id,
  sourceId,
  targetId,
  type: "related_to",
  createdAt: "2026-01-01T00:00:00.000Z",
});

describe("diffLinks", () => {
  it("reports what was added and what was dropped", () => {
    const diff = diffLinks(new Set(["a", "b"]), new Set(["b", "c"]));
    expect(diff.added).toEqual(["c"]);
    expect(diff.removed).toEqual(["a"]);
  });

  it("reports nothing when the set is unchanged", () => {
    expect(diffLinks(new Set(["a", "b"]), new Set(["b", "a"]))).toEqual({ added: [], removed: [] });
  });

  it("handles going from nothing to something and back", () => {
    expect(diffLinks(new Set(), new Set(["a"])).added).toEqual(["a"]);
    expect(diffLinks(new Set(["a"]), new Set()).removed).toEqual(["a"]);
  });
});

describe("relationshipsBetween", () => {
  const relationships = [
    relationship("r1", "a", "b"),
    relationship("r2", "b", "a"), // the same link stored the other way round
    relationship("r3", "a", "c"),
  ];

  it("finds the link whichever way it was stored", () => {
    const found = relationshipsBetween(relationships, "a", "b").map((entry) => entry.id);
    expect(found).toEqual(["r1", "r2"]);
  });

  it("is symmetric in its arguments", () => {
    expect(relationshipsBetween(relationships, "b", "a")).toEqual(
      relationshipsBetween(relationships, "a", "b"),
    );
  });

  it("returns nothing for an unlinked pair", () => {
    expect(relationshipsBetween(relationships, "b", "c")).toEqual([]);
  });
});

describe("buildLinkIndex", () => {
  it("indexes both ends of every link", () => {
    const index = buildLinkIndex([relationship("r1", "a", "b")]);
    expect([...index.get("a")!]).toEqual(["b"]);
    expect([...index.get("b")!]).toEqual(["a"]);
  });

  it("collapses a link stored twice in opposite directions", () => {
    const index = buildLinkIndex([relationship("r1", "a", "b"), relationship("r2", "b", "a")]);
    expect([...index.get("a")!]).toEqual(["b"]);
    expect(index.get("a")!.size).toBe(1);
  });

  it("never makes a resource its own neighbour", () => {
    const index = buildLinkIndex([relationship("r1", "a", "a")]);
    expect(index.get("a")).toBeUndefined();
  });

  it("returns an empty index for no relationships", () => {
    expect(buildLinkIndex([]).size).toBe(0);
  });
});
