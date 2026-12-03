// What "recently opened" means, separately from how it is drawn.
//
// The view history has been written on every open since the first version,
// exported in every backup, and shown nowhere — so this is the first thing that
// reads it. Two decisions live here rather than in the view:
//
// One row per page, not per open. The store holds an entry per open, so
// anything read twice this morning would otherwise fill the list with itself
// and push out the four other pages you looked at.
//
// A page that is no longer in the library is left out. Deleting a resource does
// not delete the history rows that mention it, and a list that offers to open
// something that is gone is worse than a shorter list.

import type { MemoryResource, ViewHistoryRecord } from "@/types/memory";

export const RECENTLY_OPENED_LIMIT = 6;

export interface RecentlyOpened {
  resource: MemoryResource;
  /** What was typed to find it, when it was found by searching. */
  query: string;
  viewedAt: string;
}

/**
 * The last few pages opened, newest first, one entry each.
 *
 * `history` is expected newest-first, as `listViewHistory` returns it, and the
 * first row for a page is the one kept — so the query shown is the one that
 * found it most recently, not the first one that ever did.
 */
export function recentlyOpened(
  history: ViewHistoryRecord[],
  resources: MemoryResource[],
  limit = RECENTLY_OPENED_LIMIT,
): RecentlyOpened[] {
  const byId = new Map(resources.map((resource) => [resource.id, resource]));
  const seen = new Set<string>();
  const recent: RecentlyOpened[] = [];

  for (const row of history) {
    if (recent.length >= limit) break;
    if (seen.has(row.resourceId)) continue;
    seen.add(row.resourceId);

    const resource = byId.get(row.resourceId);
    if (!resource) continue;

    recent.push({ resource, query: row.query ?? "", viewedAt: row.viewedAt });
  }

  return recent;
}
