import { useEffect, useMemo, useState } from "react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TagInput } from "@/components/TagInput";
import type { Collection, MemoryResource, RelationshipType, ResourceType } from "@/types/memory";
import { relatedTo, type Corpus } from "@/lib/relatedness";
import { DEFAULT_LINK_TYPE, linkTypeLabels } from "@/lib/links";
import { t } from "@/lib/i18n";
import { RESOURCE_TYPES } from "@/lib/resource-types";
import { domainOf } from "@/lib/url";
import { CueField } from "@/components/CueField";
import { Link2, Loader2, Search, X } from "lucide-react";

interface EditResourceDialogProps {
  resource: MemoryResource | undefined;
  /** The whole library, so any page can be linked — not just suggested ones. */
  resources: MemoryResource[];
  collections: Collection[];
  corpus: Corpus;
  /** What each of this resource's links says, by the id at the other end. */
  linkedTypes: Map<string, RelationshipType>;
  onClose: () => void;
  /** Resolves false when the save was refused, so the edit is not thrown away. */
  onSave: (resource: MemoryResource, links: Map<string, RelationshipType>) => Promise<boolean>;
}

/** Edits any field of a saved resource. Nothing was editable after capture before. */
export function EditResourceDialog({
  resource,
  resources,
  collections,
  corpus,
  linkedTypes,
  onClose,
  onSave,
}: EditResourceDialogProps) {
  const [draft, setDraft] = useState<MemoryResource | undefined>(resource);
  const [saving, setSaving] = useState(false);
  // Link changes are staged like every other field, so Cancel discards them.
  // A map rather than a set since F: what a link says is part of the link, and
  // changing only that is an edit the picker has to be able to stage.
  const [links, setLinks] = useState<Map<string, RelationshipType>>(linkedTypes);
  const [linkQuery, setLinkQuery] = useState("");

  useEffect(() => {
    setDraft(resource);
    setLinks(new Map(linkedTypes));
    setLinkQuery("");
    // linkedIds is rebuilt on every render upstream; the resource identifies the edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resource]);

  const byId = useMemo(() => new Map(resources.map((entry) => [entry.id, entry])), [resources]);

  const linked = useMemo(
    () =>
      [...links.keys()].map((id) => byId.get(id)).filter((entry): entry is MemoryResource => Boolean(entry)),
    [links, byId],
  );

  /**
   * With an empty box, offer what Recall already thinks is related — the common
   * case. Typing searches the whole library, which is the point of the picker:
   * linking two pages it would never have suggested.
   */
  const candidates = useMemo(() => {
    if (!draft) return [];
    const query = linkQuery.trim().toLowerCase();

    if (!query) {
      return relatedTo(draft, resources, corpus, { limit: 6, confirmedIds: new Set(links.keys()) })
        .map((entry) => entry.resource)
        .filter((entry) => !links.has(entry.id));
    }

    return resources
      .filter((entry) => {
        if (entry.id === draft.id || links.has(entry.id)) return false;
        const haystack = [entry.name, entry.tags.join(" "), entry.source?.domain ?? domainOf(entry.url)]
          .join(" ")
          .toLowerCase();
        return haystack.includes(query);
      })
      .slice(0, 8);
  }, [draft, resources, corpus, links, linkQuery]);

  if (!draft) return null;

  const update = (patch: Partial<MemoryResource>) => setDraft({ ...draft, ...patch });

  const addLink = (id: string) => {
    setLinks(new Map([...links, [id, DEFAULT_LINK_TYPE]]));
    setLinkQuery("");
  };

  const removeLink = (id: string) => {
    const next = new Map(links);
    next.delete(id);
    setLinks(next);
  };

  const retypeLink = (id: string, type: RelationshipType) => {
    setLinks(new Map([...links, [id, type]]));
  };

  const submit = async () => {
    if (!draft.name.trim()) return;
    setSaving(true);
    try {
      // Staying open on a refusal keeps the dialog's own promise: Cancel
      // discards your edits and nothing else does.
      //
      // Reviewed from here on: these fields have now been in front of someone
      // who could change them, whoever typed them first. Ranking and the
      // subject corpus discount a record only until that happens.
      if (await onSave({ ...draft, reviewed: true }, links)) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={Boolean(resource)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto bg-paper sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-serif text-2xl">{t("editTitle")}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="edit-name">{t("editName")}</Label>
            <Input
              id="edit-name"
              value={draft.name}
              onChange={(event) => update({ name: event.target.value })}
              className="border-line bg-surface/60"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="edit-url">{t("editUrl")}</Label>
            <Input
              id="edit-url"
              value={draft.url ?? ""}
              onChange={(event) => update({ url: event.target.value })}
              placeholder="https://…"
              className="border-line bg-surface/60"
            />
            <p className="text-[10px] text-ink-faint">{t("editUrlHint")}</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="edit-type">{t("editType")}</Label>
            <Select value={draft.type} onValueChange={(value) => update({ type: value as ResourceType })}>
              <SelectTrigger id="edit-type" className="border-line bg-surface/60">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RESOURCE_TYPES.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {t(option.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="edit-description">{t("editDescription")}</Label>
            <Textarea
              id="edit-description"
              value={draft.description}
              onChange={(event) => update({ description: event.target.value })}
              className="h-20 border-line bg-surface/60"
            />
          </div>

          <div className="space-y-2">
            <Label>{t("editTags")}</Label>
            <TagInput value={draft.tags} onChange={(tags) => update({ tags })} />
          </div>

          {collections.length > 0 && (
            <div className="space-y-2">
              <Label>{t("editCollections")}</Label>
              <div className="flex flex-wrap gap-2">
                {collections.map((collection) => {
                  const active = draft.collectionIds.includes(collection.id);
                  return (
                    <button
                      key={collection.id}
                      type="button"
                      onClick={() =>
                        update({
                          collectionIds: active
                            ? draft.collectionIds.filter((id) => id !== collection.id)
                            : [...draft.collectionIds, collection.id],
                        })
                      }
                      className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                        active
                          ? "border-moss-ink bg-wash text-moss-ink"
                          : "border-line text-ink-faint hover:border-moss-ink"
                      }`}
                    >
                      {collection.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="edit-notes">{t("editNotes")}</Label>
            <Textarea
              id="edit-notes"
              value={draft.notes}
              onChange={(event) => update({ notes: event.target.value })}
              className="h-28 border-line bg-surface/60"
              placeholder={t("editNotesPlaceholder")}
            />
          </div>

          <CueField
            key={draft.id}
            id="edit-when-to-remember"
            value={draft.whenToRemember}
            onChange={(whenToRemember) => update({ whenToRemember })}
            multiline
            hint={t("cueHintMultiline")}
          />

          <div className="space-y-2">
            <Label htmlFor="edit-link-search">{t("editLinkedPages")}</Label>

            {linked.length > 0 && (
              <ul className="space-y-1">
                {linked.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex items-center gap-2 rounded-md border border-line bg-surface/60 px-2.5 py-1.5 text-xs"
                  >
                    <Link2 size={12} className="shrink-0 text-moss-ink" />
                    <span className="min-w-0 flex-1 truncate" title={entry.name}>
                      {entry.name}
                    </span>
                    <Select
                      value={links.get(entry.id) ?? DEFAULT_LINK_TYPE}
                      onValueChange={(value) => retypeLink(entry.id, value as RelationshipType)}
                    >
                      <SelectTrigger
                        aria-label={t("editLinkTypeLabel", entry.name)}
                        className="h-7 w-[9.5rem] shrink-0 border-line bg-surface/60 text-[11px]"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(linkTypeLabels()).map(([value, label]) => (
                          <SelectItem key={value} value={value} className="text-xs">
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <button
                      type="button"
                      aria-label={t("editUnlink", entry.name)}
                      className="shrink-0 text-ink-faint hover:text-alert-ink"
                      onClick={() => removeLink(entry.id)}
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
              <Input
                id="edit-link-search"
                value={linkQuery}
                onChange={(event) => setLinkQuery(event.target.value)}
                placeholder={t("editLinkPlaceholder")}
                className="border-line bg-surface/60 pl-8 text-sm"
              />
            </div>

            {candidates.length > 0 ? (
              <ul className="max-h-40 space-y-0.5 overflow-y-auto rounded-md border border-dashed border-line p-1">
                {!linkQuery.trim() && (
                  <li className="px-1.5 py-1 text-[10px] uppercase tracking-widest text-ink-faint">
                    {t("editSuggested")}
                  </li>
                )}
                {candidates.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      onClick={() => addLink(entry.id)}
                      className="flex w-full items-center gap-2 rounded px-1.5 py-1.5 text-left text-xs hover:bg-wash focus-visible:bg-wash focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss-ink"
                    >
                      <span className="min-w-0 flex-1 truncate" title={entry.name}>
                        {entry.name}
                      </span>
                      <span className="shrink-0 text-[10px] text-ink-faint">
                        {entry.source?.domain || t("cardNoDomain")}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              linkQuery.trim() && (
                <p className="px-1 text-xs text-ink-faint">{t("editNothingElseMatches", linkQuery.trim())}</p>
              )
            )}

            <p className="text-[10px] text-ink-faint">{t("editLinksHint")}</p>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            className="border-line text-ink-faint"
            onClick={onClose}
            disabled={saving}
          >
            {t("editCancel")}
          </Button>
          <Button className="bg-ember text-white hover:bg-ember-deep" onClick={submit} disabled={saving}>
            {saving && <Loader2 size={16} className="mr-2 animate-spin" />}
            {t("editSave")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
