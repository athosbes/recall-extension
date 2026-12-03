import { useCallback, useEffect, useMemo, useState } from "react";
import { Library, Search, Settings as SettingsIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EditResourceDialog } from "@/components/EditResourceDialog";
import { useMemoryLibrary } from "@/hooks/useMemoryLibrary";
import { createId, repository } from "@/lib/memory";
import type { MemoryRelationship, MemoryResource, RelationshipType } from "@/types/memory";
import { DEFAULT_LINK_TYPE, diffLinks, linkTypesFor, relationshipsBetween } from "@/lib/links";
import { safeHttpUrl } from "@/lib/url";
import { LibraryView } from "@/pages/LibraryView";
import { SearchView } from "@/pages/SearchView";
import { SettingsView } from "@/pages/SettingsView";

type Tab = "library" | "search" | "settings";

export default function Dashboard() {
  const {
    resources,
    collections,
    relationships,
    screenshotIds,
    viewHistory,
    corpus,
    confirmedLinks,
    loading,
    error,
    reload,
  } = useMemoryLibrary();
  const [tab, setTab] = useState<Tab>("library");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<MemoryResource | undefined>();

  // Entry points elsewhere in the extension deep-link into a tab, a search, or
  // a single resource: the context menu passes ?q=, the popup passes ?resource=.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get("tab");
    const requestedQuery = params.get("q");

    if (requestedTab === "settings") setTab("settings");
    if (requestedQuery) {
      setQuery(requestedQuery);
      setTab("search");
    }
  }, []);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("resource");
    if (!requested || !resources.length) return;
    const match = resources.find((resource) => resource.id === requested);
    if (match) setEditing(match);
  }, [resources]);

  const openResource = useCallback(async (resource: MemoryResource, searchQuery = "") => {
    // Checked at the point of navigation, not only where the record was
    // written: a restored backup can carry any string in this field, and
    // "javascript:", "file:" and application schemes all reach the handler
    // Chrome would hand them to.
    const target = resource.url ? safeHttpUrl(resource.url) : undefined;
    if (resource.url && !target) {
      toast.error("That entry does not point at a web address. Edit it to fix the link.");
      return;
    }

    try {
      await repository.recordResourceView(resource.id, searchQuery);
    } catch (cause) {
      console.error("[Recall] Could not record the view:", cause);
    }
    if (target) window.open(target, "_blank", "noopener,noreferrer");
  }, []);

  const deleteResource = useCallback(async (resource: MemoryResource) => {
    try {
      // What was deleted comes back from the call, which is what the undo puts
      // back: the row the view handed us carries neither the screenshot nor the
      // links that went with it, and re-saving it was quietly dropping both.
      const deleted = await repository.deleteResource(resource.id);
      toast.success(`Removed “${resource.name}”`, {
        action: {
          label: "Undo",
          onClick: () => {
            if (!deleted) return;
            void repository.restoreResource(deleted).catch(() => toast.error("Could not restore it."));
          },
        },
      });
    } catch {
      toast.error("Could not remove that resource.");
    }
  }, []);

  /**
   * Brings a resource's hand-made links in line with `nextIds`, adding and
   * removing only what actually changed. The single place links are persisted,
   * so the card's one-click toggle and the edit dialog's picker cannot drift.
   */
  const setLinks = useCallback(
    async (resource: MemoryResource, next: Map<string, RelationshipType>) => {
      const current = linkTypesFor(relationships, resource.id);
      const { added, removed, retyped } = diffLinks(current, next);
      if (!added.length && !removed.length && !retyped.length) {
        return { added: 0, removed: 0, retyped: 0 };
      }

      const now = new Date().toISOString();
      await Promise.all(
        added.map((targetId) =>
          repository.putRelationship({
            id: createId("rel"),
            sourceId: resource.id,
            targetId,
            type: next.get(targetId) ?? DEFAULT_LINK_TYPE,
            createdAt: now,
          } satisfies MemoryRelationship),
        ),
      );

      // Changing what a link says rewrites the row rather than replacing it, so
      // the link keeps its id and the date it was made. Both directions, for
      // the same reason removing has to look for both.
      const retypedRows = retyped.flatMap((otherId) =>
        relationshipsBetween(relationships, resource.id, otherId).map((relationship) => ({
          ...relationship,
          type: next.get(otherId) ?? DEFAULT_LINK_TYPE,
        })),
      );
      await Promise.all(retypedRows.map((relationship) => repository.putRelationship(relationship)));

      // Links are undirected, so drop whichever direction was stored.
      const stale = removed.flatMap((otherId) => relationshipsBetween(relationships, resource.id, otherId));
      await Promise.all(stale.map((relationship) => repository.deleteRelationship(relationship.id)));

      // deleteRelationship does not broadcast, so pull the new state ourselves.
      await reload();
      return { added: added.length, removed: removed.length, retyped: retyped.length };
    },
    [relationships, reload],
  );

  /**
   * Confirms or drops a single link. A suggestion Recall made is a guess; once
   * you keep it, it becomes part of the library and outranks every guess from
   * then on.
   */
  const toggleLink = useCallback(
    async (resource: MemoryResource, other: MemoryResource, linked: boolean) => {
      try {
        // From the stored types, so confirming one suggestion does not quietly
        // reset what every other link on this resource says.
        const next = linkTypesFor(relationships, resource.id);
        if (linked) next.set(other.id, DEFAULT_LINK_TYPE);
        else next.delete(other.id);

        await setLinks(resource, next);
        toast.success(linked ? `Linked to “${other.name}”` : "Link removed");
      } catch {
        toast.error("Could not change that link.");
      }
    },
    [relationships, setLinks],
  );

  /**
   * Saves the edit dialog: the resource's own fields and its links together, so
   * Cancel discards both and one Save commits both.
   */
  const saveResource = useCallback(
    async (resource: MemoryResource, links: Map<string, RelationshipType>) => {
      if (resource.url && !safeHttpUrl(resource.url)) {
        toast.error("That URL is not an http or https address.");
        return false;
      }
      try {
        await repository.putResource(resource);
        const { added, removed, retyped } = await setLinks(resource, links);
        const retypedNote = retyped ? `, ${retyped} changed` : "";
        const linkNote =
          added || removed || retyped
            ? ` · ${added} link${added === 1 ? "" : "s"} added, ${removed} removed${retypedNote}`
            : "";
        toast.success(`Saved${linkNote}`);
        return true;
      } catch {
        toast.error("Could not save your changes.");
        return false;
      }
    },
    [setLinks],
  );

  const navigation = useMemo(
    () =>
      [
        { id: "library" as const, label: "Library", icon: Library },
        { id: "search" as const, label: "Search", icon: Search },
        { id: "settings" as const, label: "Backup & data", icon: SettingsIcon },
      ].map((entry) => ({ ...entry })),
    [],
  );

  return (
    <div className="flex min-h-screen bg-[#FBF8F1] font-sans text-[#314239]">
      <aside className="flex w-64 shrink-0 flex-col gap-8 border-r border-[#c9d3c3] p-6">
        <div className="flex items-center gap-2">
          <img src="icons/icon-32.png" alt="" className="h-8 w-8 rounded" />
          <span className="font-serif text-xl font-bold">Recall</span>
        </div>

        <nav className="flex flex-col gap-1">
          {navigation.map(({ id, label, icon: Icon }) => (
            <Button
              key={id}
              variant="ghost"
              className={`justify-start gap-3 ${
                tab === id ? "bg-[#ecf3e9] text-[#597c62]" : "text-[#7a8c7b]"
              }`}
              onClick={() => setTab(id)}
            >
              <Icon size={18} /> {label}
            </Button>
          ))}
        </nav>

        <div className="mt-auto text-[10px] uppercase tracking-widest text-[#7a8c7b]">
          {resources.length} saved · {collections.length} collection{collections.length === 1 ? "" : "s"}
        </div>
      </aside>

      <main className="max-w-5xl flex-1 overflow-y-auto p-12">
        {error ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
            <p className="mb-2 font-bold">Recall could not open your library.</p>
            <p className="mb-4">{error}</p>
            <Button variant="outline" onClick={() => void reload()}>
              Try again
            </Button>
          </div>
        ) : tab === "library" ? (
          <LibraryView
            resources={resources}
            collections={collections}
            screenshotIds={screenshotIds}
            viewHistory={viewHistory}
            corpus={corpus}
            confirmedLinks={confirmedLinks}
            onToggleLink={toggleLink}
            loading={loading}
            onOpen={openResource}
            onEdit={setEditing}
            onDelete={deleteResource}
            onSearch={(next) => {
              setQuery(next);
              setTab("search");
            }}
          />
        ) : tab === "search" ? (
          <SearchView
            resources={resources}
            collections={collections}
            screenshotIds={screenshotIds}
            query={query}
            onQueryChange={setQuery}
            onOpen={openResource}
            onEdit={setEditing}
            onDelete={deleteResource}
          />
        ) : (
          <SettingsView resources={resources} />
        )}
      </main>

      <EditResourceDialog
        resource={editing}
        resources={resources}
        collections={collections}
        corpus={corpus}
        linkedTypes={editing ? linkTypesFor(relationships, editing.id) : new Map()}
        onClose={() => setEditing(undefined)}
        onSave={saveResource}
      />
    </div>
  );
}
