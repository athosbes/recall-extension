import { describe, expect, it } from "vitest";
import { recentlyOpened, RECENTLY_OPENED_LIMIT } from "./history";
import { makeResource } from "@/test/resources";
import type { ViewHistoryRecord } from "@/types/memory";

/** A row as `recordResourceView` writes it. `minutesAgo` orders the list. */
function view(resourceId: string, query: string, minutesAgo: number): ViewHistoryRecord {
  return {
    id: `view_${resourceId}_${minutesAgo}`,
    resourceId,
    resourceName: resourceId,
    resourceType: "page",
    query,
    viewedAt: new Date(Date.UTC(2026, 0, 1, 12, -minutesAgo)).toISOString(),
  };
}

/** Newest first, as `listViewHistory` hands it over. */
function history(...rows: ViewHistoryRecord[]) {
  return [...rows].sort((a, b) => b.viewedAt.localeCompare(a.viewedAt));
}

const library = [
  makeResource({ id: "res_a", name: "Playwright" }),
  makeResource({ id: "res_b", name: "Vitest" }),
  makeResource({ id: "res_c", name: "Postgres" }),
];

describe("recentlyOpened", () => {
  it("keeps the order the history came in", () => {
    const recent = recentlyOpened(history(view("res_a", "", 10), view("res_b", "", 2)), library);
    expect(recent.map((entry) => entry.resource.id)).toEqual(["res_b", "res_a"]);
  });

  it("carries the words that found the page", () => {
    const [entry] = recentlyOpened(history(view("res_a", "browser testing", 1)), library);
    expect(entry.query).toBe("browser testing");
    expect(entry.resource.name).toBe("Playwright");
  });

  // The store holds a row per open, so anything read twice this morning would
  // otherwise fill the list with itself.
  it("names a page once however many times it was opened", () => {
    const recent = recentlyOpened(
      history(view("res_a", "latest", 1), view("res_a", "earlier", 30), view("res_b", "", 5)),
      library,
    );

    expect(recent.map((entry) => entry.resource.id)).toEqual(["res_a", "res_b"]);
    // The first row for a page wins, so the query shown is the one that found
    // it most recently rather than the first one that ever did.
    expect(recent[0].query).toBe("latest");
  });

  // Deleting a resource leaves its history rows behind, and a list that offers
  // to open something that is gone is worse than a shorter list.
  it("leaves out a page that is no longer in the library", () => {
    const recent = recentlyOpened(history(view("res_gone", "x", 1), view("res_a", "y", 2)), library);
    expect(recent.map((entry) => entry.resource.id)).toEqual(["res_a"]);
  });

  it("stops at the limit, counting pages rather than opens", () => {
    const resources = Array.from({ length: 9 }, (_, index) =>
      makeResource({ id: `res_${index}`, name: `Page ${index}` }),
    );
    const rows = resources.flatMap((resource, index) => [
      view(resource.id, "", index * 2),
      view(resource.id, "", index * 2 + 1),
    ]);

    const recent = recentlyOpened(history(...rows), resources);

    expect(recent).toHaveLength(RECENTLY_OPENED_LIMIT);
    expect(new Set(recent.map((entry) => entry.resource.id)).size).toBe(RECENTLY_OPENED_LIMIT);
  });

  it("has nothing to say about an empty history", () => {
    expect(recentlyOpened([], library)).toEqual([]);
  });

  it("has nothing to say about an empty library", () => {
    expect(recentlyOpened(history(view("res_a", "", 1)), [])).toEqual([]);
  });
});
