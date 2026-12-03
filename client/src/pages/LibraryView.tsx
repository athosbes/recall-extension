import { useCallback, useMemo, useState } from "react";
import { FolderPlus, History, Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ResourceCard } from "@/components/ResourceCard";
import { CardList } from "@/components/CardList";
import { createId, repository, sortResources } from "@/lib/memory";
import { deriveTopics, relatedTo, type Corpus } from "@/lib/relatedness";
import type { Collection, MemoryResource, SortOrder, ViewHistoryRecord } from "@/types/memory";
import { recentlyOpened } from "@/lib/history";
import { relativeTime } from "@/lib/capture";
import { plural, t, type MessageKey } from "@/lib/i18n";
import { RESOURCE_TYPES, resourceTypeLabel } from "@/lib/resource-types";

const PAGE_SIZE = 25;

/** The five ways the list can be narrowed. Sorting is not one: it keeps the set. */
interface Filters {
  collection: string;
  type: string;
  tag: string;
  domain: string;
  topic: string;
}

const NO_FILTERS: Filters = { collection: "all", type: "all", tag: "all", domain: "all", topic: "all" };

const SORTS: { value: SortOrder; label: MessageKey }[] = [
  { value: "recent", label: "sortRecent" },
  { value: "oldest", label: "sortOldest" },
  { value: "title", label: "sortTitle" },
  { value: "most-viewed", label: "sortMostViewed" },
];

interface LibraryViewProps {
  resources: MemoryResource[];
  collections: Collection[];
  /** Resource ids with a screenshot; a card loads one only if it is in here. */
  screenshotIds: Set<string>;
  /** Newest first, as the store returns it. Drawn as "recently opened". */
  viewHistory: ViewHistoryRecord[];
  corpus: Corpus;
  /** resource id → ids you linked it to by hand. */
  confirmedLinks: Map<string, Set<string>>;
  loading: boolean;
  onOpen: (resource: MemoryResource) => void;
  onEdit: (resource: MemoryResource) => void;
  onDelete: (resource: MemoryResource) => void;
  onToggleLink: (resource: MemoryResource, other: MemoryResource, linked: boolean) => void;
  onSearch: (query: string) => void;
}

export function LibraryView({
  resources,
  collections,
  screenshotIds,
  viewHistory,
  corpus,
  confirmedLinks,
  loading,
  onOpen,
  onEdit,
  onDelete,
  onToggleLink,
  onSearch,
}: LibraryViewProps) {
  const [sort, setSort] = useState<SortOrder>("recent");
  const [filters, setFilters] = useState(NO_FILTERS);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [newCollection, setNewCollection] = useState("");

  /**
   * The one way a filter changes, so that resetting the page cannot be
   * forgotten by the next filter somebody adds.
   *
   * Pressing "Show 25 more" three times and then picking a tag used to leave
   * `visible` at 100 against a different, smaller set: the narrowed view
   * correlated four times as many cards as the full one it replaced, and the
   * button underneath offered to show more of a list that had already ended.
   */
  const setFilter = useCallback((patch: Partial<Filters>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setVisible(PAGE_SIZE);
  }, []);

  const tags = useMemo(
    () => [...new Set(resources.flatMap((resource) => resource.tags))].sort(),
    [resources],
  );
  const domains = useMemo(
    () =>
      [...new Set(resources.map((resource) => resource.source?.domain).filter(Boolean) as string[])].sort(),
    [resources],
  );

  const topics = useMemo(() => deriveTopics(resources, corpus, { limit: 10 }), [resources, corpus]);

  const topicMembers = useMemo(
    () => new Set(topics.find((entry) => entry.term === filters.topic)?.resourceIds ?? []),
    [topics, filters.topic],
  );

  const filtered = useMemo(() => {
    const rows = resources.filter((resource) => {
      if (filters.collection !== "all" && !resource.collectionIds.includes(filters.collection)) return false;
      if (filters.type !== "all" && resource.type !== filters.type) return false;
      if (filters.tag !== "all" && !resource.tags.includes(filters.tag)) return false;
      if (filters.domain !== "all" && resource.source?.domain !== filters.domain) return false;
      if (filters.topic !== "all" && !topicMembers.has(resource.id)) return false;
      return true;
    });
    return sortResources(rows, sort);
  }, [resources, filters, sort, topicMembers]);

  const page = filtered.slice(0, visible);

  const recent = useMemo(() => recentlyOpened(viewHistory, resources), [viewHistory, resources]);

  // Only the cards actually on screen are correlated, so a long library does
  // not pay for neighbours nobody is looking at.
  const relatedByResource = useMemo(() => {
    const map = new Map<string, ReturnType<typeof relatedTo>>();
    for (const resource of page) {
      map.set(
        resource.id,
        relatedTo(resource, resources, corpus, { confirmedIds: confirmedLinks.get(resource.id) }),
      );
    }
    return map;
  }, [page, resources, corpus, confirmedLinks]);

  const addCollection = async () => {
    const name = newCollection.trim();
    if (!name) return;
    if (collections.some((collection) => collection.name.toLowerCase() === name.toLowerCase())) {
      toast.error(t("libraryDuplicateCollection"));
      return;
    }
    await repository.putCollection({
      id: createId("col"),
      name,
      order: collections.length,
      createdAt: new Date().toISOString(),
    });
    setNewCollection("");
    toast.success(t("libraryCollectionCreated", name));
  };

  const removeCollection = async (collection: Collection) => {
    await repository.deleteCollection(collection.id);
    if (filters.collection === collection.id) setFilter({ collection: "all" });
    toast.success(t("libraryCollectionRemoved", collection.name));
  };

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="animate-spin text-ember-ink" size={28} />
      </div>
    );
  }

  return (
    <div>
      <header className="mb-8">
        <p className="mb-2 text-[10px] font-black uppercase tracking-widest text-ink-faint">
          {t("libraryEyebrow")}
        </p>
        <h1 className="mb-3 font-serif text-4xl font-bold tracking-tight">
          {plural(resources.length, "libraryCountOne", "libraryCountMany")}
        </h1>
        <p className="max-w-xl text-ink-soft">{t("libraryLead")}</p>
      </header>

      {recent.length > 0 && (
        <section aria-labelledby="recently-opened" className="mb-8">
          <h2
            id="recently-opened"
            className="mb-3 flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-ink-faint"
          >
            <History size={12} /> {t("libraryRecentlyOpened")}
          </h2>
          <ul className="flex flex-wrap gap-2">
            {recent.map(({ resource, query, viewedAt }) => (
              <li key={resource.id}>
                <button
                  type="button"
                  onClick={() => onOpen(resource)}
                  className="group flex max-w-xs items-baseline gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-left text-xs text-ink hover:border-moss-ink focus-visible:border-moss-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss-ink"
                >
                  <span className="truncate font-bold group-hover:text-moss-ink">{resource.name}</span>
                  <span className="shrink-0 text-[10px] text-ink-faint">
                    {/* The words that found it, which is the part of this the
                        history alone could tell you. */}
                    {query ? t("libraryFoundBy", query) : relativeTime(viewedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mb-8 rounded-xl border border-line bg-surface/40 p-4">
        <div className="mb-3 flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-ink-faint">
          <FolderPlus size={12} /> {t("libraryCollections")}
        </div>
        <div className="mb-3 flex flex-wrap gap-2">
          {collections.length === 0 && <p className="text-xs text-ink-faint">{t("libraryNoCollections")}</p>}
          {collections.map((collection) => {
            const count = resources.filter((resource) =>
              resource.collectionIds.includes(collection.id),
            ).length;
            return (
              <span
                key={collection.id}
                className="group inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-xs text-moss-ink"
              >
                {collection.name}
                <span className="text-ink-faint">{count}</span>
                <button
                  type="button"
                  aria-label={t("libraryDeleteCollection", collection.name)}
                  className="rounded opacity-0 transition-opacity group-hover:opacity-60 hover:!opacity-100 focus-visible:!opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-alert-ink"
                  onClick={() => void removeCollection(collection)}
                >
                  <Trash2 size={11} />
                </button>
              </span>
            );
          })}
        </div>
        <div className="flex max-w-sm gap-2">
          <Input
            value={newCollection}
            onChange={(event) => setNewCollection(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && void addCollection()}
            placeholder={t("libraryNewCollection")}
            className="h-8 border-line bg-surface/60 text-sm"
          />
          <Button
            size="sm"
            className="h-8 bg-moss text-white hover:bg-moss-deep"
            aria-label={t("libraryAddCollection")}
            onClick={() => void addCollection()}
          >
            <Plus size={14} />
          </Button>
        </div>
      </section>

      {topics.length > 0 && (
        <section className="mb-8 rounded-xl border border-line bg-wash/30 p-4">
          <div className="mb-3 flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-ink-faint">
            <Sparkles size={12} /> {t("librarySubjects")}
          </div>
          <div className="flex flex-wrap gap-2">
            {/* Derived from what you saved, not from the tags you typed. */}
            {topics.map((entry) => (
              <button
                key={entry.term}
                type="button"
                onClick={() => setFilter({ topic: filters.topic === entry.term ? "all" : entry.term })}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors ${
                  filters.topic === entry.term
                    ? "border-ember-ink bg-ember text-white"
                    : "border-line bg-surface text-moss-ink hover:border-moss-ink"
                }`}
              >
                {entry.term}
                <span className={filters.topic === entry.term ? "text-white/70" : "text-ink-faint"}>
                  {entry.size}
                </span>
              </button>
            ))}
            {filters.topic !== "all" && (
              <button
                type="button"
                onClick={() => setFilter({ topic: "all" })}
                className="text-xs text-ink-faint underline hover:text-ember-ink"
              >
                {t("libraryClear")}
              </button>
            )}
          </div>
        </section>
      )}

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <FilterSelect value={sort} onChange={(value) => setSort(value as SortOrder)} label={t("filterSort")}>
          {SORTS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {t(option.label)}
            </SelectItem>
          ))}
        </FilterSelect>

        {collections.length > 0 && (
          <FilterSelect
            value={filters.collection}
            onChange={(value) => setFilter({ collection: value })}
            label={t("filterCollection")}
          >
            <SelectItem value="all">{t("filterAllCollections")}</SelectItem>
            {collections.map((collection) => (
              <SelectItem key={collection.id} value={collection.id}>
                {collection.name}
              </SelectItem>
            ))}
          </FilterSelect>
        )}

        <FilterSelect
          value={filters.type}
          onChange={(value) => setFilter({ type: value })}
          label={t("filterType")}
        >
          <SelectItem value="all">{t("filterAllTypes")}</SelectItem>
          {RESOURCE_TYPES.map(({ value }) => (
            <SelectItem key={value} value={value}>
              {resourceTypeLabel(value)}
            </SelectItem>
          ))}
        </FilterSelect>

        {tags.length > 0 && (
          <FilterSelect
            value={filters.tag}
            onChange={(value) => setFilter({ tag: value })}
            label={t("filterTag")}
          >
            <SelectItem value="all">{t("filterAllTags")}</SelectItem>
            {tags.map((option) => (
              <SelectItem key={option} value={option}>
                #{option}
              </SelectItem>
            ))}
          </FilterSelect>
        )}

        {domains.length > 0 && (
          <FilterSelect
            value={filters.domain}
            onChange={(value) => setFilter({ domain: value })}
            label={t("filterSite")}
          >
            <SelectItem value="all">{t("filterAllSites")}</SelectItem>
            {domains.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </FilterSelect>
        )}

        {filtered.length !== resources.length && (
          <span className="text-xs text-ink-faint">
            {t("filterCount", filtered.length, resources.length)}
          </span>
        )}
      </div>

      {resources.length === 0 ? (
        <EmptyLibrary />
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border-2 border-dashed border-line bg-surface/30 py-12 text-center">
          <p className="text-ink-faint">{t("libraryNoMatch")}</p>
        </div>
      ) : (
        <>
          <CardList>
            {page.map((resource) => (
              <ResourceCard
                key={resource.id}
                resource={resource}
                collections={collections}
                hasScreenshot={screenshotIds.has(resource.id)}
                related={relatedByResource.get(resource.id)}
                onOpen={onOpen}
                onEdit={onEdit}
                onDelete={onDelete}
                onToggleLink={onToggleLink}
              />
            ))}
          </CardList>

          {visible < filtered.length && (
            <div className="mt-8 text-center">
              <Button
                variant="outline"
                className="border-line text-ink-faint"
                onClick={() => setVisible((current) => current + PAGE_SIZE)}
              >
                {t("libraryShowMore", Math.min(PAGE_SIZE, filtered.length - visible))}
              </Button>
            </div>
          )}

          <p className="mt-8 text-center text-xs text-ink-faint">
            {t("librarySearchInsteadLead")}{" "}
            <button
              className="rounded underline hover:text-ember-ink focus-visible:text-ember-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss-ink"
              onClick={() => onSearch("")}
            >
              {t("librarySearchInstead")}
            </button>
          </p>
        </>
      )}
    </div>
  );
}

function FilterSelect({
  value,
  onChange,
  label,
  children,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="h-8 w-auto min-w-[9rem] border-line bg-surface/60 text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>{children}</SelectContent>
    </Select>
  );
}

function EmptyLibrary() {
  return (
    <div className="rounded-xl border-2 border-dashed border-line bg-surface/30 px-6 py-16 text-center">
      <h3 className="mb-2 font-serif text-2xl font-bold">{t("emptyTitle")}</h3>
      <p className="mx-auto mb-6 max-w-md text-sm leading-relaxed text-ink-soft">
        {t("emptyBodyStart")}{" "}
        <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11px]">Ctrl</kbd>{" "}
        <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11px]">Shift</kbd>{" "}
        <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11px]">S</kbd>
        {t("emptyBodyEnd")}
      </p>
      <p className="text-xs text-ink-faint">{t("emptyHint")}</p>
    </div>
  );
}
