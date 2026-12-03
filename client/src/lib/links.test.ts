import { describe, expect, it } from "vitest";
import { buildLinkIndex, diffLinks, linkTypesFor, relationshipsBetween } from "./links";
import type { MemoryRelationship, RelationshipType } from "@/types/memory";

const relationship = (
  id: string,
  sourceId: string,
  targetId: string,
  type: RelationshipType = "related_to",
  createdAt = "2026-01-01T00:00:00.000Z",
): MemoryRelationship => ({ id, sourceId, targetId, type, createdAt });

/** The staged shape the dialog hands to the dashboard: id → what it says. */
const staged = (...entries: [string, RelationshipType][]) => new Map(entries);

const related = (...ids: string[]) =>
  staged(...ids.map((id) => [id, "related_to"] as [string, RelationshipType]));

describe("diffLinks", () => {
  it("reports what was added and what was dropped", () => {
    const diff = diffLinks(related("a", "b"), related("b", "c"));
    expect(diff.added).toEqual(["c"]);
    expect(diff.removed).toEqual(["a"]);
    expect(diff.retyped).toEqual([]);
  });

  it("reports nothing when the links are unchanged", () => {
    expect(diffLinks(related("a", "b"), related("b", "a"))).toEqual({
      added: [],
      removed: [],
      retyped: [],
    });
  });

  it("handles going from nothing to something and back", () => {
    expect(diffLinks(new Map(), related("a")).added).toEqual(["a"]);
    expect(diffLinks(related("a"), new Map()).removed).toEqual(["a"]);
  });

  // The change the old two-list diff could not express: still linked, saying
  // something else. Dropping and re-adding would have expressed it by losing
  // the row's id and the date the link was made.
  it("reports a link that stayed but changed what it says", () => {
    const diff = diffLinks(related("a"), staged(["a", "alternative_to"]));
    expect(diff).toEqual({ added: [], removed: [], retyped: ["a"] });
  });

  it("does not call a new link a retyped one", () => {
    const diff = diffLinks(new Map(), staged(["a", "solves"]));
    expect(diff).toEqual({ added: ["a"], removed: [], retyped: [] });
  });
});

describe("linkTypesFor", () => {
  it("reads a link from either end", () => {
    const links = [relationship("rel_1", "a", "b", "used_with")];
    expect(linkTypesFor(links, "a").get("b")).toBe("used_with");
    expect(linkTypesFor(links, "b").get("a")).toBe("used_with");
  });

  it("leaves out links this resource is not part of", () => {
    expect([...linkTypesFor([relationship("rel_1", "b", "c")], "a")]).toEqual([]);
  });

  // Every link stored before the picker existed carries the default, so this is
  // what an upgraded library looks like.
  it("reports the default for a link stored without a choice", () => {
    expect(linkTypesFor([relationship("rel_1", "a", "b")], "a").get("b")).toBe("related_to");
  });

  it("keeps the later of two rows for one pair", () => {
    const links = [
      relationship("rel_1", "a", "b", "related_to", "2026-01-01T00:00:00.000Z"),
      relationship("rel_2", "b", "a", "part_of", "2026-02-01T00:00:00.000Z"),
    ];
    expect(linkTypesFor(links, "a").get("b")).toBe("part_of");
    // Whichever order they arrive in.
    expect(linkTypesFor([...links].reverse(), "a").get("b")).toBe("part_of");
  });

  it("never makes a resource its own neighbour", () => {
    expect([...linkTypesFor([relationship("rel_1", "a", "a")], "a")]).toEqual([]);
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
