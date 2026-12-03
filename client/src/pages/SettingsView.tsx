import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Bookmark, Download, Loader2, ShieldCheck, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { repository } from "@/lib/memory";
import { collectBookmarks, planBookmarkImport, type BookmarkImportPlan } from "@/lib/bookmarks";
import { downloadJson } from "@/lib/capture";
import { CONFIRM_BEFORE_SAVE_DEFAULT, readConfirmBeforeSave, writeConfirmBeforeSave } from "@/lib/settings";
import type { MemoryResource } from "@/types/memory";

interface SettingsViewProps {
  resources: MemoryResource[];
}

export function SettingsView({ resources }: SettingsViewProps) {
  const [lastBackup, setLastBackup] = useState<number | undefined>();
  const [capturesSinceBackup, setCapturesSinceBackup] = useState(0);
  const [persisted, setPersisted] = useState<boolean | undefined>();
  const [usage, setUsage] = useState<{ used: number; quota: number } | undefined>();
  /** The import, worked out and waiting to be confirmed. */
  const [bookmarkPlan, setBookmarkPlan] = useState<BookmarkImportPlan | undefined>();
  const [importing, setImporting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    async function load() {
      if (typeof chrome !== "undefined" && chrome.storage) {
        const stored = await chrome.storage.local.get(["lastBackupDate", "capturesSinceBackup"]);
        setLastBackup(typeof stored.lastBackupDate === "number" ? stored.lastBackupDate : undefined);
        setCapturesSinceBackup(
          typeof stored.capturesSinceBackup === "number" ? stored.capturesSinceBackup : 0,
        );
      }
      if (navigator.storage?.estimate) {
        const estimate = await navigator.storage.estimate();
        setUsage({ used: (estimate.usage ?? 0) / 1048576, quota: (estimate.quota ?? 0) / 1048576 });
      }
      if (navigator.storage?.persisted) setPersisted(await navigator.storage.persisted());
    }
    void load();
  }, [resources]);

  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  const needsBackup = !lastBackup || Date.now() - lastBackup > sevenDays || capturesSinceBackup >= 50;
  // Guard the ratio: quota is 0 when the browser declines to report an estimate.
  const usedFraction = usage && usage.quota > 0 ? usage.used / usage.quota : 0;

  const exportBackup = async () => {
    try {
      const snapshot = await repository.exportSnapshot();
      downloadJson(`recall-backup-${new Date().toISOString().slice(0, 10)}.json`, snapshot);
      if (typeof chrome !== "undefined" && chrome.storage) {
        await chrome.storage.local.set({ lastBackupDate: Date.now(), capturesSinceBackup: 0 });
      }
      setLastBackup(Date.now());
      setCapturesSinceBackup(0);
      toast.success(`Exported ${snapshot.resources.length} resources`);
    } catch {
      toast.error("Backup failed.");
    }
  };

  const restoreBackup = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const { added, merged, rejected } = await repository.importSnapshot(JSON.parse(await file.text()));
      // Rows that failed validation are reported rather than passed over. A
      // count that does not add up is the only clue the user gets that the file
      // contained something this version will not store, and silence there is
      // what makes a tampered backup look like a clean restore.
      const skipped = rejected ? ` ${rejected} entr${rejected === 1 ? "y was" : "ies were"} skipped.` : "";
      toast.success(
        added || merged
          ? `Restored — ${added} added, ${merged} updated.${skipped}`
          : `Nothing new to restore; your library is already up to date.${skipped}`,
      );
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not read that backup.");
    } finally {
      event.target.value = "";
    }
  };

  /**
   * Reads the bookmark tree, asking for permission at the moment of use.
   *
   * `chrome.bookmarks` is optional rather than required, so nobody is asked to
   * hand over their whole bookmark tree at install for a feature they may never
   * run — and the request has to be the first thing this does, because Chrome
   * only honours it while the click that started it is still the current user
   * gesture. Awaiting anything first loses that.
   */
  const previewBookmarks = async () => {
    if (typeof chrome === "undefined" || !chrome.permissions?.request) {
      toast.error("Open Recall from its toolbar icon to import bookmarks.");
      return;
    }

    let granted = false;
    try {
      granted = await chrome.permissions.request({ permissions: ["bookmarks"] });
    } catch (cause) {
      console.error("[Recall] Bookmark permission request failed:", cause);
    }
    if (!granted) {
      toast.info("Recall cannot read your bookmarks without that permission.");
      return;
    }

    setImporting(true);
    try {
      const [tree, existing, collections] = await Promise.all([
        chrome.bookmarks.getTree(),
        repository.listResources(),
        repository.listCollections(),
      ]);
      const plan = planBookmarkImport(collectBookmarks(tree), { existing, collections });

      if (plan.resources.length === 0) {
        const already = plan.duplicates ? ` All ${plan.duplicates} are already in your library.` : "";
        toast.info(`Nothing new to import.${already}`);
        await releaseBookmarkPermission();
        return;
      }
      setBookmarkPlan(plan);
    } catch (cause) {
      console.error("[Recall] Could not read the bookmarks:", cause);
      toast.error("Could not read your bookmarks.");
    } finally {
      setImporting(false);
    }
  };

  /**
   * Hands the permission back once the tree has been read.
   *
   * Recall needs it for the seconds this takes and never again, and a
   * permission that stays granted is one the user has to remember to revoke.
   * Importing a second time costs one more click on the prompt, which is the
   * right price.
   */
  const releaseBookmarkPermission = async () => {
    try {
      await chrome.permissions.remove({ permissions: ["bookmarks"] });
    } catch {
      // Keeping it is not a failure worth reporting over a finished import.
    }
  };

  const runBookmarkImport = async () => {
    if (!bookmarkPlan) return;
    setImporting(true);
    try {
      await repository.importResources({
        resources: bookmarkPlan.resources,
        collections: bookmarkPlan.collections,
      });
      const shelves = bookmarkPlan.collections.length;
      toast.success(
        `Imported ${bookmarkPlan.resources.length} bookmark${bookmarkPlan.resources.length === 1 ? "" : "s"}` +
          (shelves ? ` into ${shelves} new collection${shelves === 1 ? "" : "s"}.` : "."),
      );
      setBookmarkPlan(undefined);
      await releaseBookmarkPermission();
    } catch (cause) {
      console.error("[Recall] Bookmark import failed:", cause);
      toast.error("The import failed. Your library was not changed.");
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-10">
      <header>
        <h1 className="mb-3 font-serif text-4xl font-bold">Backup &amp; data</h1>
        <p className="text-[#627168]">
          Recall keeps everything in this browser profile. That means nobody else can read it — and that
          nobody else has a copy if the profile goes away.
        </p>
      </header>

      <section className="relative overflow-hidden rounded-2xl border border-[#c9d3c3] bg-white p-8 shadow-sm">
        {needsBackup && resources.length > 0 && (
          <div className="absolute right-0 top-0 flex items-center gap-2 bg-[#D85A3E] px-4 py-1 text-[10px] font-bold uppercase tracking-widest text-white">
            <AlertTriangle size={10} /> Backup recommended
          </div>
        )}

        <h2 className="mb-2 font-serif text-xl font-bold">Your data</h2>
        <p className="mb-6 text-sm text-[#627168]">
          {resources.length} resource{resources.length === 1 ? "" : "s"} · last backup{" "}
          {lastBackup ? new Date(lastBackup).toLocaleDateString() : "never"}
          {capturesSinceBackup > 0 && ` · ${capturesSinceBackup} captured since`}
        </p>

        <div className="flex flex-wrap gap-3">
          <Button
            className="gap-2 bg-[#D85A3E] text-white hover:bg-[#c44d32]"
            onClick={() => void exportBackup()}
          >
            <Download size={16} /> Export full backup
          </Button>
          <Button
            variant="outline"
            className="gap-2 border-[#597c62] text-[#597c62] hover:bg-[#ecf3e9]"
            onClick={() => fileInput.current?.click()}
          >
            <Upload size={16} /> Restore from backup
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={restoreBackup}
          />
        </div>

        <p className="mt-4 text-xs text-[#7a8c7b]">
          Restoring merges into what you already have, matching pages by address — it will not create a second
          copy of something you re-captured.
        </p>
      </section>

      <section className="rounded-2xl border border-[#c9d3c3] bg-white p-8 shadow-sm">
        <div className="mb-2 flex items-center gap-2">
          <Bookmark size={20} className="text-[#597c62]" />
          <h2 className="font-serif text-xl font-bold">Bring in your bookmarks</h2>
        </div>
        <p className="mb-6 text-sm leading-relaxed text-[#627168]">
          Recall reads your browser bookmarks once, asks for permission at that moment, and hands the
          permission back afterwards. Each folder you made becomes a collection. Pages already in your library
          are matched by address and left alone.
        </p>

        {bookmarkPlan ? (
          <div className="space-y-4 rounded-xl border border-[#597c62]/30 bg-[#ecf3e9] p-5">
            <p className="text-sm text-[#314239]">
              <span className="font-bold">{bookmarkPlan.resources.length}</span> to import
              {bookmarkPlan.collections.length > 0 && (
                <>
                  {" "}
                  into <span className="font-bold">{bookmarkPlan.collections.length}</span> new collection
                  {bookmarkPlan.collections.length === 1 ? "" : "s"}
                </>
              )}
              .{bookmarkPlan.duplicates > 0 && ` ${bookmarkPlan.duplicates} already in your library.`}
              {bookmarkPlan.skipped > 0 &&
                ` ${bookmarkPlan.skipped} skipped — not a web address Recall can open.`}
            </p>
            <p className="text-xs text-[#597c62]">
              They arrive unreviewed: findable straight away, but their titles — which the pages wrote, not
              you — will not shape your subjects or tag suggestions until you have opened them.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                className="gap-2 bg-[#597c62] text-white hover:bg-[#4a6a53]"
                onClick={() => void runBookmarkImport()}
                disabled={importing}
              >
                {importing ? <Loader2 size={16} className="animate-spin" /> : <Bookmark size={16} />}
                Import {bookmarkPlan.resources.length}
              </Button>
              <Button
                variant="ghost"
                className="text-[#7a8c7b]"
                onClick={() => {
                  setBookmarkPlan(undefined);
                  void releaseBookmarkPermission();
                }}
                disabled={importing}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="outline"
            className="gap-2 border-[#597c62] text-[#597c62] hover:bg-[#ecf3e9]"
            onClick={() => void previewBookmarks()}
            disabled={importing}
          >
            {importing ? <Loader2 size={16} className="animate-spin" /> : <Bookmark size={16} />}
            Import browser bookmarks
          </Button>
        )}
      </section>

      <section className="rounded-2xl border border-[#c9d3c3] bg-[#ecf3e9]/30 p-8 shadow-sm">
        <div className="mb-2 flex items-center gap-2">
          <ShieldCheck size={20} className="text-[#597c62]" />
          <h2 className="font-serif text-xl font-bold">Storage</h2>
        </div>
        <p className="mb-6 text-sm leading-relaxed text-[#627168]">
          Recall asks the browser to mark its data as persistent, so it is not evicted when disk space runs
          low.{" "}
          {persisted === undefined
            ? ""
            : persisted
              ? "This browser has granted that."
              : "This browser has not granted that yet — it usually does once you have used the extension a few times."}
        </p>

        {usage && usage.quota > 0 && (
          <div className="space-y-2">
            <div className="flex justify-between text-[10px] font-bold uppercase tracking-wider text-[#7a8c7b]">
              <span>Used</span>
              <span>
                {usage.used.toFixed(1)} MB of {usage.quota.toFixed(0)} MB
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full border border-[#c9d3c3] bg-white">
              <div
                className={`h-full ${usedFraction > 0.8 ? "bg-red-400" : "bg-[#597c62]"}`}
                style={{ width: `${Math.min(100, usedFraction * 100)}%` }}
              />
            </div>
            {usedFraction > 0.8 && (
              <p className="text-[10px] font-bold text-red-500">
                Storage is nearly full. Export a backup and remove what you no longer need.
              </p>
            )}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-[#c9d3c3] bg-white/40 p-8">
        <h2 className="mb-4 font-serif text-xl font-bold">Capture</h2>
        <ConfirmBeforeSaveToggle />
      </section>
    </div>
  );
}

function ConfirmBeforeSaveToggle() {
  const [enabled, setEnabled] = useState(CONFIRM_BEFORE_SAVE_DEFAULT);

  useEffect(() => {
    void readConfirmBeforeSave().then(setEnabled);
  }, []);

  return (
    <div className="flex items-center justify-between rounded-xl border border-[#c9d3c3] bg-[#ecf3e9]/30 p-4">
      <div className="space-y-0.5">
        <Label htmlFor="confirm-before-save" className="text-sm font-bold">
          Review before saving
        </Label>
        <p className="text-[10px] text-[#7a8c7b]">
          Keep the capture form open so you can edit the suggestions. Turn it off and clicking the Recall icon
          saves the page straight away, with the name, description and tags the page supplies.
        </p>
      </div>
      <Switch
        id="confirm-before-save"
        checked={enabled}
        onCheckedChange={async (checked) => {
          setEnabled(checked);
          await writeConfirmBeforeSave(checked);
        }}
      />
    </div>
  );
}
