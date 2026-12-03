import { ExternalLink, Camera, Link2, Link2Off, Pencil, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Collection, MemoryResource } from "@/types/memory";
import type { RelatedResource } from "@/lib/relatedness";
import { relativeTime } from "@/lib/capture";
import { t } from "@/lib/i18n";
import { resourceTypeLabel } from "@/lib/resource-types";
import { useScreenshot } from "@/hooks/useScreenshot";
import { CARD_TITLE_ATTRIBUTE } from "@/lib/list-focus";

interface ResourceCardProps {
  resource: MemoryResource;
  collections: Collection[];
  matchedFields?: string[];
  /** Whether this resource has a screenshot, so one is loaded only when it does. */
  hasScreenshot?: boolean;
  /** Other saved pages on the same subject, strongest first. */
  related?: RelatedResource[];
  onOpen: (resource: MemoryResource) => void;
  onEdit: (resource: MemoryResource) => void;
  onDelete: (resource: MemoryResource) => void;
  /** Persist or drop a hand-made link between two resources. */
  onToggleLink?: (resource: MemoryResource, other: MemoryResource, linked: boolean) => void;
}

export function ResourceCard({
  resource,
  collections,
  matchedFields,
  hasScreenshot = false,
  related,
  onOpen,
  onEdit,
  onDelete,
  onToggleLink,
}: ResourceCardProps) {
  const memberships = collections.filter((collection) => resource.collectionIds.includes(collection.id));
  // Read from its own store while this card is mounted, rather than carried on
  // the row — see lib/memory.ts. The guard that used to be here has not gone
  // away: `asStoredImage` checks the stored type against the same allow-list
  // before anything builds a URL out of it, which is the same defence applied
  // one layer closer to the bytes.
  const screenshot = useScreenshot(resource.id, hasScreenshot);

  return (
    <article className="group relative overflow-hidden rounded-xl border border-line bg-surface/50 p-6 shadow-sm">
      <div className="absolute bottom-0 left-0 top-0 w-1 bg-ember" />

      <div className="mb-3 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <Badge
              variant="secondary"
              className="border-none bg-wash text-[9px] font-black uppercase tracking-tighter text-moss-ink"
            >
              {resourceTypeLabel(resource.type)}
            </Badge>
            {/* `source` can be missing on records written by older versions. */}
            <span className="text-[10px] text-ink-faint">{resource.source?.domain || t("cardNoDomain")}</span>
            <span className="text-[10px] text-ink-faint">
              {t("cardSaved", relativeTime(resource.createdAt))}
            </span>
          </div>
          {/* A heading with a button in it, rather than an `h3` with a click
              handler. The old version could not be reached by Tab, operated by
              Enter or found by anything that lists a page's controls — it only
              looked like a link because the cursor changed. The heading stays,
              because the card is announced by it; the button is the part that
              opens the page. `data-card-title` is what the arrow keys in
              CardList move between. */}
          <h3 className="truncate font-serif text-xl font-bold">
            <button
              type="button"
              {...{ [CARD_TITLE_ATTRIBUTE]: true }}
              className="max-w-full cursor-pointer truncate rounded text-left transition-colors group-hover:text-ember-ink focus-visible:text-ember-ink focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss-ink focus-visible:ring-offset-2 focus-visible:ring-offset-paper"
              onClick={() => onOpen(resource)}
              title={resource.name}
            >
              {resource.name}
            </button>
          </h3>
        </div>

        {/* `group-focus-within` and not just `focus-within`: the row has to
            appear when the card's *title* takes the focus too, which is the
            first thing a keyboard reaches. Hidden actions that a user has
            already tabbed into are worse than always-visible ones. */}
        <div className="flex shrink-0 gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-ink-faint"
            aria-label={t("cardOpen")}
            onClick={() => onOpen(resource)}
          >
            <ExternalLink size={16} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-ink-faint"
            aria-label={t("cardEdit")}
            onClick={() => onEdit(resource)}
          >
            <Pencil size={16} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-ink-faint hover:text-alert-ink"
            aria-label={t("cardDelete")}
            onClick={() => onDelete(resource)}
          >
            <Trash2 size={16} />
          </Button>
        </div>
      </div>

      {resource.description && (
        <p className="mb-3 line-clamp-3 text-sm leading-relaxed text-ink-soft">{resource.description}</p>
      )}

      {resource.notes && (
        <p className="mb-3 border-l-2 border-line pl-3 text-xs italic leading-relaxed text-ink-faint">
          {resource.notes}
        </p>
      )}

      {screenshot && (
        <div className="mb-3 overflow-hidden rounded-lg border border-line bg-surface">
          <img src={screenshot} className="h-auto max-h-64 w-full object-contain" alt="" />
        </div>
      )}

      {related && related.length > 0 && (
        <div className="mb-3 border-t border-dashed border-line pt-3">
          <div className="mb-2 text-[10px] font-black uppercase tracking-widest text-ink-faint">
            {t("cardRelatedHeading")}
          </div>
          <ul className="space-y-1.5">
            {related.map((entry) => (
              <li key={entry.resource.id} className="flex items-start gap-2 text-xs">
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate rounded text-left text-moss-ink hover:text-ember-ink hover:underline focus-visible:text-ember-ink focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss-ink"
                  onClick={() => onOpen(entry.resource)}
                  title={entry.resource.name}
                >
                  {entry.resource.name}
                </button>
                {/* The reason is the point: a score alone tells you nothing. A
                    link you made by hand says so even when the two pages share
                    no vocabulary at all — which is exactly when it is worth saying. */}
                {(entry.confirmed || entry.sharedTerms.length > 0) && (
                  <span className="shrink-0 text-[10px] text-ink-faint">
                    {entry.confirmed
                      ? t("cardLinkedByYou")
                      : t("cardSharedTerms", entry.sharedTerms.slice(0, 2).join(", "))}
                  </span>
                )}
                {onToggleLink && (
                  <button
                    type="button"
                    aria-label={entry.confirmed ? t("cardRemoveLink") : t("cardKeepLink")}
                    title={entry.confirmed ? t("cardRemoveLink") : t("cardKeepLink")}
                    className="shrink-0 rounded text-ink-faint opacity-0 transition-opacity hover:text-moss-ink group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:text-moss-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss-ink"
                    onClick={() => onToggleLink(resource, entry.resource, !entry.confirmed)}
                  >
                    {entry.confirmed ? <Link2Off size={12} /> : <Link2 size={12} />}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {memberships.map((collection) => (
          <Badge
            key={collection.id}
            variant="outline"
            className="border-moss-ink/40 text-[10px] text-moss-ink"
          >
            {collection.name}
          </Badge>
        ))}
        {resource.tags.map((tag) => (
          <span key={tag} className="text-[10px] text-ink-faint">
            #{tag}
          </span>
        ))}
        {hasScreenshot && <Camera size={11} className="text-ember-ink" />}
        {matchedFields?.length ? (
          <span className="ml-auto text-[9px] uppercase tracking-widest text-ink-faint opacity-70">
            {t("cardMatchedFields", matchedFields.join(", "))}
          </span>
        ) : null}
      </div>
    </article>
  );
}
