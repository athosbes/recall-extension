// A resource factory for the component tests.
//
// Separate from the one in memory.test.ts on purpose: that one builds a record
// to put through the storage layer and names its fields after what the storage
// layer cares about. This one builds a record for a view to render, so it
// defaults everything a view never reads and takes what a view does.

import type { Collection, MemoryResource, ResourceType } from "@/types/memory";

export interface ResourceOptions {
  id?: string;
  name?: string;
  type?: ResourceType;
  url?: string;
  domain?: string;
  description?: string;
  notes?: string;
  tags?: string[];
  concepts?: string[];
  collectionIds?: string[];
  reviewed?: boolean;
  viewCount?: number;
  /** Days ago it was saved, so a sort by date has something to sort on. */
  savedDaysAgo?: number;
}

export function makeResource(options: ResourceOptions = {}): MemoryResource {
  const name = options.name ?? "A saved page";
  const domain = options.domain ?? "example.com";
  const url = options.url ?? `https://${domain}/${encodeURIComponent(name)}`;
  const saved = new Date(Date.now() - (options.savedDaysAgo ?? 0) * 86_400_000).toISOString();

  return {
    id: options.id ?? `res_${name.replace(/\W+/g, "_").toLowerCase()}`,
    name,
    type: options.type ?? "page",
    url,
    normalizedUrl: url,
    description: options.description ?? "",
    whenToRemember: [],
    concepts: options.concepts ?? [],
    tags: options.tags ?? [],
    collectionIds: options.collectionIds ?? [],
    notes: options.notes ?? "",
    reviewed: options.reviewed ?? true,
    source: { title: name, url, domain, savedAt: saved },
    feedback: { useful: 0, veryUseful: 0, notUseful: 0 },
    createdAt: saved,
    updatedAt: saved,
    viewCount: options.viewCount ?? 0,
  };
}

export function makeCollection(id: string, name: string, order = 0): Collection {
  return { id, name, order, createdAt: new Date().toISOString() };
}
