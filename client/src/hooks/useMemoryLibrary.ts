import { useCallback, useEffect, useMemo, useState } from "react";
import { repository } from "@/lib/memory";
import { onMemoryChanged } from "@/lib/events";
import { buildCorpus } from "@/lib/relatedness";
import { buildLinkIndex } from "@/lib/links";
import type { Collection, MemoryRelationship, MemoryResource } from "@/types/memory";

/**
 * Loads the library and keeps it in step with writes from any context — the
 * popup, the service worker, or another dashboard tab.
 */
export function useMemoryLibrary() {
  const [resources, setResources] = useState<MemoryResource[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [relationships, setRelationships] = useState<MemoryRelationship[]>([]);
  /** Resource ids that have a screenshot stored. See hooks/useScreenshot.ts. */
  const [screenshotIds, setScreenshotIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>();

  const reload = useCallback(async () => {
    try {
      const [nextResources, nextCollections, nextRelationships, nextScreenshotIds] = await Promise.all([
        repository.listResources(),
        repository.listCollections(),
        repository.listRelationships(),
        // Keys only, so knowing which cards have an image costs almost nothing.
        repository.listScreenshotIds(),
      ]);
      setResources(nextResources);
      setCollections(nextCollections);
      setRelationships(nextRelationships);
      setScreenshotIds(new Set(nextScreenshotIds));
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
    return onMemoryChanged(() => void reload());
  }, [reload]);

  // One pass over the library, reused by every component that needs to relate
  // resources to each other.
  const corpus = useMemo(() => buildCorpus(resources), [resources]);

  /** resource id → the ids you have linked it to by hand, in both directions. */
  const confirmedLinks = useMemo(() => buildLinkIndex(relationships), [relationships]);

  return {
    resources,
    collections,
    relationships,
    screenshotIds,
    corpus,
    confirmedLinks,
    loading,
    error,
    reload,
  };
}
