// Search where the capture form is.
//
// Recall's claim is that you find a page again by describing it, and until this
// existed the only way to do that was the toolbar icon, a link, a page load and
// a new tab — four steps from the one surface the user already had open. The
// rows come from whoever renders this, which in the popup means the library it
// had loaded anyway: searching here costs nothing it had not already paid.

import { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { repository } from "@/lib/memory";
import { searchMemory } from "@/lib/retrieval";
import type { MemoryResource, SearchResult } from "@/types/memory";

interface LibrarySearchProps {
  /** The rows to search. Already in memory; this does not read the store. */
  library: MemoryResource[];
  query: string;
  onQueryChange: (query: string) => void;
  /** Opens one result. The caller owns the navigation, and the guard on it. */
  onOpen: (resource: MemoryResource) => void;
  /** Hands the query to the dashboard, where the whole result list lives. */
  onOpenAll: (query: string) => void;
}

/** Enough to recognise the one you meant; the rest are a click away. */
const SHOWN = 5;

/** Long enough that a typed word is ranked once rather than per letter. */
const DEBOUNCE_MS = 120;

export function LibrarySearch({ library, query, onQueryChange, onOpen, onOpenAll }: LibrarySearchProps) {
  const [results, setResults] = useState<SearchResult[]>([]);
  const trimmed = query.trim();

  useEffect(() => {
    if (!trimmed) {
      setResults([]);
      return;
    }

    let current = true;
    const timer = setTimeout(() => {
      // The same loader the dashboard passes, so a result ranks here exactly as
      // it would there — and so only the candidates' vectors are read.
      searchMemory(
        library,
        trimmed,
        (ids) => repository.getEmbeddings(ids),
        (score) => repository.scanPageText(score),
      )
        .then((next) => {
          if (current) setResults(next);
        })
        .catch((error) => {
          console.error("[Recall] Search failed:", error);
          if (current) setResults([]);
        });
    }, DEBOUNCE_MS);

    return () => {
      // Two guards, for two races: the timer for a keystroke that has not run
      // yet, the flag for a search already in flight whose answer is now stale.
      current = false;
      clearTimeout(timer);
    };
  }, [library, trimmed]);

  const shown = results.slice(0, SHOWN);

  return (
    <div className="mb-4">
      <div className="relative">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
        <Input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            // Enter opens the best match. Not intercepting Escape is deliberate:
            // in a popup that is the key that closes the window, which is what
            // someone pressing it wants, so the "×" clears instead.
            if (event.key === "Enter" && shown.length > 0) {
              event.preventDefault();
              onOpen(shown[0].resource);
            }
          }}
          placeholder={t("searchPlaceholder")}
          aria-label={t("searchLabel")}
          className="h-9 border-line bg-surface/50 pl-9 pr-8 text-sm"
        />
        {query && (
          <button
            type="button"
            onClick={() => onQueryChange("")}
            aria-label={t("searchClear")}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-faint transition-colors hover:text-ember-ink"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {trimmed && (
        <div className="mt-3">
          {shown.length === 0 ? (
            <p className="px-1 py-4 text-center text-xs text-ink-faint">{t("searchNoMatch")}</p>
          ) : (
            <ul className="space-y-0.5">
              {shown.map((result) => (
                <li key={result.resource.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(result.resource)}
                    className="w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-wash focus-visible:bg-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss-ink"
                  >
                    <span className="block truncate text-sm font-medium">{result.resource.name}</span>
                    <span className="block truncate text-[10px] text-ink-faint">
                      {result.resource.source?.domain || t("searchNoAddress")}
                      {result.matchedFields.length > 0 &&
                        ` · ${t("searchMatchedFields", result.matchedFields.join(", "))}`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {results.length > shown.length && (
            <button
              type="button"
              onClick={() => onOpenAll(trimmed)}
              className="mt-1 px-2 text-[11px] text-moss-ink underline decoration-dotted hover:text-ember-ink"
            >
              {t("searchMoreInLibrary", results.length - shown.length)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
