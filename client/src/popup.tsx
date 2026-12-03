import { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { repository } from "@/lib/memory";
import { buildResourceDraft, downloadJson, readPageMetadata, relativeTime } from "@/lib/capture";
import { CueField } from "@/components/CueField";
import { matchPendingScreenshot, PENDING_SCREENSHOT_KEY } from "@/lib/pending-screenshot";
import { readConfirmBeforeSave } from "@/lib/settings";
import { normalizeUrl, safeHttpUrl, safeImageDataUrl } from "@/lib/url";
import type { Collection, MemoryResource, PortableResource, ResourceType } from "@/types/memory";
import { imageToDataUrl } from "@/lib/image";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TagInput } from "@/components/TagInput";
import { LibrarySearch } from "@/components/LibrarySearch";
import { buildCorpus, suggestCollection, suggestTags } from "@/lib/relatedness";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Image as ImageIcon,
  Library,
  Loader2,
  Save,
  Settings as SettingsIcon,
  Sparkles,
  X,
} from "lucide-react";
import { Toaster, toast } from "sonner";
import "@/index.css";

/**
 * Collects a crop the service worker left behind, if it belongs to this page.
 *
 * Returns the match so the caller can tell the user about a crop it refused to
 * attach: dropping it in silence would be safe but baffling, since the user
 * took that screenshot on purpose and is owed an explanation of where it went.
 */
async function takePendingScreenshot(tab: chrome.tabs.Tab | undefined) {
  const bag = await chrome.storage.session.get(PENDING_SCREENSHOT_KEY);
  const match = matchPendingScreenshot(bag?.[PENDING_SCREENSHOT_KEY], {
    tabId: tab?.id,
    normalizedUrl: normalizeUrl(tab?.url),
  });

  // A crop that was attached is spent; a stale one is gone. One waiting for
  // another page stays, so opening Recall there still picks it up.
  if (match.status === "ready" || match.status === "expired") {
    await chrome.storage.session.remove(PENDING_SCREENSHOT_KEY);
  }
  return match;
}

/**
 * Counts a capture towards the backup reminder.
 *
 * At module scope because two paths save a new page now — the form, and the
 * one-click save below — and the count has to move for both.
 */
async function bumpCaptureCount() {
  const { capturesSinceBackup } = await chrome.storage.local.get("capturesSinceBackup");
  const count = typeof capturesSinceBackup === "number" ? capturesSinceBackup : 0;
  await chrome.storage.local.set({ capturesSinceBackup: count + 1 });
}

const RESOURCE_TYPES: { value: ResourceType; label: string }[] = [
  { value: "page", label: "Web page" },
  { value: "documentation", label: "Documentation" },
  { value: "tool", label: "Tool / app" },
  { value: "script", label: "Script / code" },
  { value: "document", label: "Document / PDF" },
  { value: "note", label: "Note" },
];

function openDashboard(search = "") {
  window.open(chrome.runtime.getURL(`index.html${search}`), "_blank");
}

// Exported for the capture-flow tests. The branches worth covering — a page
// that is already saved, and the one-click path that writes and closes before
// the form is ever drawn — are all decided inside this component, and the mount
// below is the only thing in the file that needs a document to exist.
export function Popup() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [tab, setTab] = useState<chrome.tabs.Tab | undefined>();
  const [collections, setCollections] = useState<Collection[]>([]);
  const [library, setLibrary] = useState<MemoryResource[]>([]);
  /**
   * Portable, not a bare row: in this form the record and its screenshot are
   * one thing the user edits and saves together, so the draft carries the image
   * inline as a data URL — a pending crop arrives as one, and a stored image is
   * read back into one below.
   */
  const [draft, setDraft] = useState<PortableResource | undefined>();
  /** The record already in the library for this URL, when there is one. */
  const [existing, setExisting] = useState<MemoryResource | undefined>();
  /** Where an attached crop was taken, so the thumbnail can say. */
  const [screenshotFrom, setScreenshotFrom] = useState<string | undefined>();
  /** Set when the one-click path saved without ever showing the form. */
  const [savedWithoutReview, setSavedWithoutReview] = useState<string | undefined>();
  /**
   * What is typed into the search row.
   *
   * It lives here rather than inside the search component because it decides
   * what the rest of the popup is for: with something typed, this window is a
   * way back to a page you saved, and the capture form for the page in front of
   * you is not what you are looking at it for.
   */
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;

  const update = useCallback(
    (patch: Partial<PortableResource>) =>
      setDraft((current) => (current ? { ...current, ...patch } : current)),
    [],
  );

  /**
   * Opens a search result, counting the visit the way the library does.
   *
   * The address is checked before it is opened even though it came out of the
   * user's own library: a record can have arrived in a backup file, and an
   * imported "javascript:" URL opened from here would run in the tab.
   */
  const openResult = useCallback(
    async (resource: MemoryResource) => {
      const target = safeHttpUrl(resource.url);
      if (!target) {
        toast.error("That entry does not point at a web address.");
        return;
      }
      try {
        await repository.recordResourceView(resource.id, query.trim());
      } catch (error) {
        // The page is still worth opening; only the ranking data is lost.
        console.error("[Recall] Could not record the view:", error);
      }
      window.open(target, "_blank", "noopener,noreferrer");
      window.close();
    },
    [query],
  );

  useEffect(() => {
    async function initialise() {
      // The one-click path closes the window itself; dropping the spinner
      // first would flash an editable form over a record already written.
      let closing = false;
      try {
        if (typeof chrome === "undefined" || !chrome.tabs) {
          setDraft(buildResourceDraft({} as chrome.tabs.Tab, undefined));
          return;
        }

        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        setTab(activeTab);
        const [savedCollections, savedResources] = await Promise.all([
          repository.listCollections(),
          repository.listResources(),
        ]);
        setCollections(savedCollections);
        setLibrary(savedResources);

        // Collected before the already-saved branch below returns. Reading it
        // after that branch is what used to strand a crop taken on a page you
        // had already bookmarked: it was never consumed there, and the next
        // unrelated capture picked it up instead.
        const pending = await takePendingScreenshot(activeTab);
        if (pending.status === "elsewhere") {
          toast.info(`A screenshot from ${pending.domain} is waiting — open Recall on that page.`);
        }
        if (pending.status === "ready") setScreenshotFrom(pending.domain);

        // Is this page already saved? That decision drives the whole popup.
        const saved = activeTab?.url ? await repository.findByUrl(activeTab.url) : undefined;
        if (saved) {
          setExisting(saved);
          // A crop taken just now wins; otherwise the stored image is read out
          // of its own store and re-encoded, because this form holds one value.
          const stored = pending.status === "ready" ? undefined : await repository.getScreenshot(saved.id);
          setDraft({
            ...saved,
            screenshot:
              pending.status === "ready" ? pending.dataUrl : stored ? imageToDataUrl(stored) : undefined,
          });
          return;
        }

        const metadata = activeTab ? await readPageMetadata(activeTab) : undefined;
        const fresh: PortableResource = buildResourceDraft(activeTab ?? ({} as chrome.tabs.Tab), metadata);
        if (pending.status === "ready") fresh.screenshot = pending.dataUrl;

        setDraft(fresh);

        // "Review before saving", turned off.
        //
        // This is the reader that setting never had: it was written by a switch
        // in Settings and read by nothing, so turning it off changed no
        // behaviour whatsoever while promising one-click saving. Either the
        // control had to go or this had to exist.
        //
        // The record keeps `reviewed: false` from buildResourceDraft, because
        // that is precisely what happened — nobody saw the title, description
        // or tags the page supplied before they were stored.
        if (!fresh.normalizedUrl || !fresh.name.trim()) return;
        if (await readConfirmBeforeSave()) return;

        try {
          await repository.putPortableResource(fresh);
          await bumpCaptureCount();
          closing = true;
          setSavedWithoutReview(fresh.name);
          setTimeout(() => window.close(), 1600);
        } catch (quickSaveError) {
          // Falling through leaves the form on screen, which is where someone
          // whose save just failed wants to be.
          console.error("[Recall] One-click save failed:", quickSaveError);
        }
      } catch (error) {
        console.error("[Recall] Capture failed:", error);
        toast.error("Could not read this page.");
      } finally {
        if (!closing) setLoading(false);
      }
    }
    void initialise();
  }, []);

  // The corpus only changes when the library does, so keep it out of the
  // per-keystroke path.
  const corpus = useMemo(() => buildCorpus(library), [library]);

  // Keyed on the subject signature rather than every field, so typing a long
  // note does not re-rank suggestions under the cursor.
  const suggestedTags = useMemo(() => {
    if (!draft || existing) return [];
    return suggestTags(draft, library, corpus, { limit: 4 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [corpus, library, existing, draft?.name, draft?.tags.join(",")]);

  const suggestedCollection = useMemo(() => {
    if (!draft || existing || draft.collectionIds.length) return undefined;
    return suggestCollection(draft, library, collections, corpus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [corpus, library, collections, existing, draft?.name, draft?.collectionIds.length]);

  const persist = async (resource: PortableResource, message: string) => {
    setSaving(true);
    try {
      // The one write that treats the row and the screenshot as a single
      // decision — which is what pressing Save in this form is.
      await repository.putPortableResource(resource);
      toast.success(message);
      setTimeout(() => window.close(), 900);
    } catch (error) {
      console.error("[Recall] Save failed:", error);
      toast.error("Failed to save. Your library was not changed.");
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!draft?.name.trim()) {
      toast.error("Give this a name first.");
      return;
    }
    // The form was on screen and this is the user pressing Save, so whatever
    // the page asserted has now been seen by someone who can correct it. That
    // is the whole of what `reviewed` records.
    await persist({ ...draft, reviewed: true }, existing ? "Updated in Recall" : "Saved to Recall");
    if (!existing) await bumpCaptureCount();
  };

  /** Deliberate opt-out of dedup, for a page whose content genuinely changed. */
  const handleSaveAsNew = async () => {
    if (!draft) return;
    const metadata = tab ? await readPageMetadata(tab) : undefined;
    const fresh = buildResourceDraft(tab ?? ({} as chrome.tabs.Tab), metadata);
    await persist(
      {
        ...fresh,
        notes: draft.notes,
        tags: draft.tags,
        whenToRemember: draft.whenToRemember,
        reviewed: true,
      },
      "Saved as a new entry",
    );
  };

  const handleCaptureArea = async () => {
    if (tab?.id === undefined) return;
    setCapturing(true);
    try {
      // The service worker drives this: clicking the page to drag closes the
      // popup, so the flow cannot be awaited here.
      //
      // No tab id is sent. The worker resolves the active tab itself, so that
      // which tab gets injected into and photographed is never something a
      // message gets to choose.
      void chrome.runtime.sendMessage({ type: "START_AREA_CAPTURE" });
      toast.info("Drag to select an area — Recall will reopen with the crop.");
      setTimeout(() => window.close(), 600);
    } catch {
      toast.error("Could not start the capture.");
      setCapturing(false);
    }
  };

  // The same guard the library applies: a draft can be an existing record, and
  // an existing record can have come out of a backup.
  const screenshot = safeImageDataUrl(draft?.screenshot);

  // One-click saving means the only chance to say what was written is here.
  // Writing to the library and closing in silence is the behaviour that makes
  // people distrust a capture tool.
  if (savedWithoutReview) {
    return (
      <div className="flex h-[280px] w-[400px] flex-col items-center justify-center gap-3 bg-[#FBF8F1] px-8 text-[#314239]">
        <CheckCircle2 size={32} className="text-[#597c62]" />
        <p className="font-serif text-lg font-bold">Saved to Recall</p>
        <p className="line-clamp-2 text-center text-xs text-[#597c62]">{savedWithoutReview}</p>
        <p className="text-center text-[10px] text-[#7a8c7b]">
          Saved straight away because “Review before saving” is off. The name, description and tags came from
          the page — edit them any time in the library.
        </p>
      </div>
    );
  }

  if (loading || !draft) {
    return (
      <div className="flex h-[500px] w-[400px] items-center justify-center bg-[#FBF8F1]">
        <Loader2 className="animate-spin text-[#D85A3E]" size={32} />
      </div>
    );
  }

  return (
    <div className="max-h-[600px] w-[400px] overflow-y-auto bg-[#FBF8F1] p-6 font-sans text-[#314239]">
      <header className="mb-5 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <img src="icons/icon-32.png" alt="" className="h-8 w-8 rounded" />
          <h1 className="font-serif text-xl font-bold tracking-tight">
            {existing ? "Already in Recall" : "Capture"}
          </h1>
        </div>
        <Button variant="ghost" size="icon" onClick={() => window.close()} aria-label="Close">
          <X size={20} />
        </Button>
      </header>

      <LibrarySearch
        library={library}
        query={query}
        onQueryChange={setQuery}
        onOpen={(resource) => void openResult(resource)}
        onOpenAll={(text) => openDashboard(`?q=${encodeURIComponent(text)}`)}
      />

      {!searching &&
        (existing ? (
          <div className="mb-5 flex items-start gap-2 rounded-lg border border-[#597c62]/30 bg-[#ecf3e9] p-3 text-xs text-[#597c62]">
            <CheckCircle2 size={14} className="mt-0.5 shrink-0" />
            <div>
              <p className="font-bold">You saved this page {relativeTime(existing.createdAt)}.</p>
              <p className="opacity-80">
                {existing.viewCount
                  ? `Opened ${existing.viewCount} time${existing.viewCount === 1 ? "" : "s"} since. `
                  : ""}
                Edits below update that entry instead of adding a duplicate.
              </p>
            </div>
          </div>
        ) : (
          <div className="mb-4 flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-[#7a8c7b]">
            <Sparkles size={12} /> This page filled these in — worth a look
          </div>
        ))}

      {!searching && (
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="name">Name</Label>
            <Input
              id="name"
              value={draft.name}
              onChange={(event) => update({ name: event.target.value })}
              className="border-[#c9d3c3] bg-white/50"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="type">Type</Label>
            <Select value={draft.type} onValueChange={(value) => update({ type: value as ResourceType })}>
              <SelectTrigger id="type" className="border-[#c9d3c3] bg-white/50">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RESOURCE_TYPES.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="description">Description</Label>
            <Textarea
              id="description"
              value={draft.description}
              onChange={(event) => update({ description: event.target.value })}
              className="h-20 border-[#c9d3c3] bg-white/50"
            />
          </div>

          <div className="space-y-2">
            <Label>Tags</Label>
            <TagInput value={draft.tags} onChange={(tags) => update({ tags })} />
            {suggestedTags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[10px] uppercase tracking-widest text-[#7a8c7b]">
                  From similar saves
                </span>
                {suggestedTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => update({ tags: [...draft.tags, tag] })}
                    className="rounded-full border border-dashed border-[#c9d3c3] px-2 py-0.5 text-xs text-[#597c62] transition-colors hover:border-[#597c62] hover:bg-[#ecf3e9]"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
            )}
          </div>

          {collections.length > 0 && (
            <div className="space-y-2">
              <Label>Collection</Label>
              <Select
                value={draft.collectionIds[0] ?? "none"}
                onValueChange={(value) => update({ collectionIds: value === "none" ? [] : [value] })}
              >
                <SelectTrigger className="border-[#c9d3c3] bg-white/50">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No collection</SelectItem>
                  {collections.map((collection) => (
                    <SelectItem key={collection.id} value={collection.id}>
                      {collection.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {suggestedCollection && (
                <button
                  type="button"
                  onClick={() => update({ collectionIds: [suggestedCollection.collection.id] })}
                  className="text-[11px] text-[#597c62] underline decoration-dotted hover:text-[#D85A3E]"
                >
                  Looks like “{suggestedCollection.collection.name}” — add it?
                </button>
              )}
            </div>
          )}

          <CueField
            key={draft.id}
            id="when-to-remember"
            value={draft.whenToRemember}
            onChange={(whenToRemember) => update({ whenToRemember })}
            hint="The words you would search for in six months. Weighted just under the title."
          />

          <div className="space-y-2">
            <Label htmlFor="notes">Notes</Label>
            <Textarea
              id="notes"
              value={draft.notes}
              onChange={(event) => update({ notes: event.target.value })}
              className="h-24 border-[#c9d3c3] bg-white/50 placeholder:text-[#7a8c7b]"
              placeholder="Why is this worth keeping?"
            />
          </div>

          <div className="space-y-2">
            <Label className="flex items-center justify-between">
              Visual context
              <Button
                variant="ghost"
                size="sm"
                className="h-6 gap-1 text-[10px] text-[#D85A3E] hover:bg-[#D85A3E]/10 hover:text-[#D85A3E]"
                onClick={handleCaptureArea}
                disabled={capturing || tab?.id === undefined}
              >
                {capturing ? <Loader2 size={10} className="animate-spin" /> : <Camera size={10} />}
                {screenshot ? "Recapture" : "Capture area"}
              </Button>
            </Label>
            {screenshot ? (
              <>
                <div className="group relative overflow-hidden rounded-md border border-[#c9d3c3] bg-white">
                  <img src={screenshot} className="h-auto max-h-32 w-full object-cover" alt="Captured area" />
                  <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-white"
                      onClick={() => {
                        update({ screenshot: undefined });
                        setScreenshotFrom(undefined);
                      }}
                    >
                      <X size={14} className="mr-1" /> Remove
                    </Button>
                  </div>
                </div>
                {/* An image attached from the queue is the one case where what you
                  see was not taken just now, so it says where it came from. */}
                {screenshotFrom && (
                  <p className="text-[10px] text-[#7a8c7b]">Captured from {screenshotFrom}</p>
                )}
              </>
            ) : (
              <div className="flex h-20 flex-col items-center justify-center rounded-md border-2 border-dashed border-[#c9d3c3] bg-white/30 text-[#7a8c7b]">
                <ImageIcon size={20} className="mb-1 opacity-50" />
                <span className="text-[10px]">No screenshot attached</span>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3 pt-2">
            <div className="flex gap-3">
              <Button
                className="flex-1 bg-[#D85A3E] text-white hover:bg-[#c44d32]"
                onClick={handleSave}
                disabled={saving}
              >
                {saving ? (
                  <Loader2 className="mr-2 animate-spin" size={18} />
                ) : (
                  <Save className="mr-2" size={18} />
                )}
                {existing ? "Update" : "Save to Recall"}
              </Button>
              {existing ? (
                <Button
                  variant="outline"
                  className="border-[#c9d3c3] text-[#7a8c7b]"
                  onClick={() => openDashboard(`?resource=${encodeURIComponent(existing.id)}`)}
                >
                  <Library size={16} className="mr-1" /> Open
                </Button>
              ) : (
                <Button
                  variant="outline"
                  className="flex-1 border-[#c9d3c3] text-[#7a8c7b]"
                  onClick={() => window.close()}
                >
                  Cancel
                </Button>
              )}
            </div>

            {existing && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-[11px] text-[#7a8c7b] hover:text-[#597c62]"
                onClick={handleSaveAsNew}
                disabled={saving}
              >
                Save as a separate entry instead
              </Button>
            )}

            <div className="flex items-center justify-between border-t border-[#c9d3c3]/50 pt-2">
              <Button
                variant="ghost"
                size="sm"
                className="h-8 gap-1 text-[10px] text-[#7a8c7b] hover:text-[#597c62]"
                onClick={() => openDashboard()}
              >
                <SettingsIcon size={12} /> Library &amp; settings
              </Button>

              <Button
                variant="ghost"
                size="sm"
                className="h-8 gap-1 text-[10px] text-amber-600 hover:bg-amber-50 hover:text-amber-700"
                onClick={async () => {
                  try {
                    downloadJson("recall-emergency-export.json", await repository.listResources());
                    toast.success("Exported");
                  } catch {
                    toast.error("Export failed");
                  }
                }}
              >
                <AlertCircle size={12} /> Emergency export
              </Button>
            </div>
          </div>
        </div>
      )}

      <footer className="mt-6 border-t border-[#c9d3c3] pt-4 text-center text-[10px] text-[#7a8c7b]">
        Everything stays on this device.
      </footer>
    </div>
  );
}

const container = document.getElementById("popup-root");
// The Toaster is a sibling of Popup, not a child of its main branch.
//
// Inside, it mounted only once the capture form rendered — so the one message
// that fires before then, "a screenshot from <domain> is waiting", was
// published to a Toaster that did not exist yet and was never seen. Here it is
// mounted for as long as the popup is, through every branch Popup returns.
if (container)
  createRoot(container).render(
    <>
      <Toaster position="top-center" />
      <Popup />
    </>,
  );
