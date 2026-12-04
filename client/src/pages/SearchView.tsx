import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { ResourceCard } from "@/components/ResourceCard";
import { CardList } from "@/components/CardList";
import { searchMemory } from "@/lib/retrieval";
import { plural, t } from "@/lib/i18n";
import { repository } from "@/lib/memory";
import type { Collection, MemoryResource, SearchResult } from "@/types/memory";

interface SearchViewProps {
  resources: MemoryResource[];
  collections: Collection[];
  /** Resource ids with a screenshot; a card loads one only if it is in here. */
  screenshotIds: Set<string>;
  query: string;
  onQueryChange: (query: string) => void;
  onOpen: (resource: MemoryResource, query: string) => void;
  onEdit: (resource: MemoryResource) => void;
  onDelete: (resource: MemoryResource) => void;
}

export function SearchView({
  resources,
  collections,
  screenshotIds,
  query,
  onQueryChange,
  onOpen,
  onEdit,
  onDelete,
}: SearchViewProps) {
  const [results, setResults] = useState<SearchResult[]>([]);

  // Debounced so typing does not kick off a scan of the whole library on every
  // keystroke; `searchMemory` reads stored embeddings and computes none.
  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      // The loader is what keeps a keystroke off every vector in the library:
      // only the records that matched on words get one read for them.
      void searchMemory(
        resources,
        query,
        (ids) => repository.getEmbeddings(ids),
        // And the scanner is what lets a query reach the text of the pages
        // themselves, where the setting has stored any. With it off the store
        // is empty and the walk costs a transaction and nothing else.
        (score) => repository.scanPageText(score),
      ).then((next) => {
        if (!cancelled) setResults(next);
      });
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, resources]);

  return (
    <div>
      <header className="mb-8">
        <p className="mb-2 text-[10px] font-black uppercase tracking-widest text-ink-faint">
          {t("searchEyebrow")}
        </p>
        <h1 className="mb-3 font-serif text-4xl font-bold tracking-tight">{t("searchTitle")}</h1>
        <p className="max-w-xl text-ink-soft">{t("searchLead")}</p>
      </header>

      <div className="relative mb-10">
        <div className="absolute left-4 top-1/2 -translate-y-1/2 text-ink-faint">
          <Search size={22} />
        </div>
        <Input
          autoFocus
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={t("searchBigPlaceholder")}
          className="rounded-xl border-line bg-surface py-7 pl-14 text-lg shadow-sm focus-visible:ring-ember-ink"
        />
      </div>

      {!query.trim() ? (
        <p className="text-sm text-ink-faint">
          {resources.length
            ? plural(resources.length, "searchScopeOne", "searchScopeMany")
            : t("searchEmptyLibrary")}
        </p>
      ) : results.length === 0 ? (
        <div className="rounded-xl border-2 border-dashed border-line bg-surface/30 py-12 text-center">
          <p className="text-ink-faint">{t("searchNothingMatched", query)}</p>
        </div>
      ) : (
        <CardList>
          <p className="text-xs uppercase tracking-widest text-ink-faint">
            {plural(results.length, "searchResultCountOne", "searchResultCountMany")}
          </p>
          {results.map((result) => (
            <ResourceCard
              key={result.resource.id}
              resource={result.resource}
              collections={collections}
              hasScreenshot={screenshotIds.has(result.resource.id)}
              matchedFields={result.matchedFields}
              onOpen={(resource) => onOpen(resource, query)}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          ))}
        </CardList>
      )}
    </div>
  );
}
