import { useCallback, useEffect, useMemo, useState } from "react";
import { repository } from "@/lib/memory";
import { onMemoryChanged } from "@/lib/events";
import { buildCorpus } from "@/lib/relatedness";
import type { Collection, MemoryRelationship, MemoryResource } from "@/types/memory";

/**
 * Loads the library and keeps it in step with writes from any context — the
 * popup, the service worker, or another dashboard tab.
 */
export function useMemoryLibrary() {
  const [resources, setResources] = useState<MemoryResource[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [relationships, setRelationships] = useState<MemoryRelationship[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>();

  const reload = useCallback(async () => {
    try {
      const [nextResources, nextCollections, nextRelationships] = await Promise.all([
        repository.listResources(),
        repository.listCollections(),
        repository.listRelationships(),
      ]);
      setResources(nextResources);
      setCollections(nextCollections);
      setRelationships(nextRelationships);
      setError(undefined);
    } catch (cause) {
      console.error("[Recall] Could not read your library:", cause);
      setError(cause instanceof Error ? cause.message : "Could not read your library.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    void repository.requestPersistence();
    return onMemoryChanged(() => void reload());
  }, [reload]);

  // One pass over the library, reused by every component that needs to relate
  // resources to each other.
  const corpus = useMemo(() => buildCorpus(resources), [resources]);

  /** resource id → the ids you have linked it to by hand, in both directions. */
  const confirmedLinks = useMemo(() => {
    const links = new Map<string, Set<string>>();
    const connect = (from: string, to: string) => {
      const existing = links.get(from) ?? new Set<string>();
      existing.add(to);
      links.set(from, existing);
    };
    for (const relationship of relationships) {
      connect(relationship.sourceId, relationship.targetId);
      connect(relationship.targetId, relationship.sourceId);
    }
    return links;
  }, [relationships]);

  return { resources, collections, relationships, corpus, confirmedLinks, loading, error, reload };
}
