import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bookmark,
  CalendarClock,
  Download,
  Loader2,
  Palette,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { repository } from "@/lib/memory";
import { collectBookmarks, planBookmarkImport, type BookmarkImportPlan } from "@/lib/bookmarks";
import { downloadJson } from "@/lib/capture";
import {
  AUTO_BACKUP_DEFAULT,
  CAPTURE_PAGE_TEXT_DEFAULT,
  CONFIRM_BEFORE_SAVE_DEFAULT,
  readAutoBackup,
  readCapturePageText,
  readConfirmBeforeSave,
  writeAutoBackup,
  writeCapturePageText,
  writeConfirmBeforeSave,
} from "@/lib/settings";
import { BACKUP_FOLDER, BACKUP_KEEP } from "@/lib/backup";
import { plural, t, type MessageKey } from "@/lib/i18n";
import { useTheme } from "@/contexts/ThemeContext";
import { THEME_CHOICES, type ThemeChoice } from "@/lib/theme";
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
      toast.success(t("settingsExported", snapshot.resources.length));
    } catch {
      toast.error(t("settingsBackupFailed"));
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
      const skipped = rejected ? ` ${plural(rejected, "settingsSkippedOne", "settingsSkippedMany")}` : "";
      toast.success(
        added || merged
          ? t("settingsRestored", added, merged, skipped)
          : t("settingsNothingToRestore", skipped),
      );
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : t("settingsUnreadableBackup"));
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
      toast.error(t("settingsOpenFromToolbarBookmarks"));
      return;
    }

    let granted = false;
    try {
      granted = await chrome.permissions.request({ permissions: ["bookmarks"] });
    } catch (cause) {
      console.error("[Recall] Bookmark permission request failed:", cause);
    }
    if (!granted) {
      toast.info(t("settingsNoBookmarkPermission"));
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
        const already = plan.duplicates ? t("settingsAlreadyInLibrary", plan.duplicates) : "";
        toast.info(t("settingsNothingToImport", already));
        await releaseBookmarkPermission();
        return;
      }
      setBookmarkPlan(plan);
    } catch (cause) {
      console.error("[Recall] Could not read the bookmarks:", cause);
      toast.error(t("settingsBookmarksUnreadable"));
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
        plural(bookmarkPlan.resources.length, "settingsImportedOne", "settingsImportedMany") +
          (shelves ? plural(shelves, "settingsImportedIntoOne", "settingsImportedIntoMany") : "."),
      );
      setBookmarkPlan(undefined);
      await releaseBookmarkPermission();
    } catch (cause) {
      console.error("[Recall] Bookmark import failed:", cause);
      toast.error(t("settingsImportFailed"));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-10">
      <header>
        <h1 className="mb-3 font-serif text-4xl font-bold">{t("settingsTitle")}</h1>
        <p className="text-ink-soft">{t("settingsLead")}</p>
      </header>

      <section className="relative overflow-hidden rounded-2xl border border-line bg-surface p-8 shadow-sm">
        {needsBackup && resources.length > 0 && (
          <div className="absolute right-0 top-0 flex items-center gap-2 bg-ember px-4 py-1 text-[10px] font-bold uppercase tracking-widest text-white">
            <AlertTriangle size={10} /> {t("settingsBackupRecommended")}
          </div>
        )}

        <h2 className="mb-2 font-serif text-xl font-bold">{t("settingsYourData")}</h2>
        <p className="mb-6 text-sm text-ink-soft">
          {plural(resources.length, "settingsResourceCountOne", "settingsResourceCountMany")}{" "}
          {t(
            "settingsLastBackup",
            lastBackup ? new Date(lastBackup).toLocaleDateString() : t("settingsNever"),
          )}
          {capturesSinceBackup > 0 && ` ${t("settingsCapturedSince", capturesSinceBackup)}`}
        </p>

        <div className="flex flex-wrap gap-3">
          <Button
            className="gap-2 bg-ember text-white hover:bg-ember-deep"
            onClick={() => void exportBackup()}
          >
            <Download size={16} /> {t("settingsExportFull")}
          </Button>
          <Button
            variant="outline"
            className="gap-2 border-moss-ink text-moss-ink hover:bg-wash"
            onClick={() => fileInput.current?.click()}
          >
            <Upload size={16} /> {t("settingsRestoreFrom")}
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={restoreBackup}
          />
        </div>

        <p className="mt-4 text-xs text-ink-faint">{t("settingsRestoreHint")}</p>
      </section>

      <section className="rounded-2xl border border-line bg-surface p-8 shadow-sm">
        <div className="mb-2 flex items-center gap-2">
          <CalendarClock size={20} className="text-moss-ink" />
          <h2 className="font-serif text-xl font-bold">{t("settingsAutoBackupHeading")}</h2>
        </div>
        <AutoBackupToggle />
      </section>

      <section className="rounded-2xl border border-line bg-surface p-8 shadow-sm">
        <div className="mb-2 flex items-center gap-2">
          <Bookmark size={20} className="text-moss-ink" />
          <h2 className="font-serif text-xl font-bold">{t("settingsBookmarksHeading")}</h2>
        </div>
        <p className="mb-6 text-sm leading-relaxed text-ink-soft">{t("settingsBookmarksLead")}</p>

        {bookmarkPlan ? (
          <div className="space-y-4 rounded-xl border border-moss-ink/30 bg-wash p-5">
            <p className="text-sm text-ink">
              <span className="font-bold">{bookmarkPlan.resources.length}</span> {t("settingsPlanToImport")}
              {bookmarkPlan.collections.length > 0 &&
                ` ${plural(bookmarkPlan.collections.length, "settingsPlanIntoOne", "settingsPlanIntoMany")}`}
              .{bookmarkPlan.duplicates > 0 && t("settingsPlanDuplicates", bookmarkPlan.duplicates)}
              {bookmarkPlan.skipped > 0 && t("settingsPlanSkipped", bookmarkPlan.skipped)}
            </p>
            <p className="text-xs text-moss-ink">{t("settingsPlanUnreviewed")}</p>
            <div className="flex flex-wrap gap-3">
              <Button
                className="gap-2 bg-moss text-white hover:bg-moss-deep"
                onClick={() => void runBookmarkImport()}
                disabled={importing}
              >
                {importing ? <Loader2 size={16} className="animate-spin" /> : <Bookmark size={16} />}
                {t("settingsImportCount", bookmarkPlan.resources.length)}
              </Button>
              <Button
                variant="ghost"
                className="text-ink-faint"
                onClick={() => {
                  setBookmarkPlan(undefined);
                  void releaseBookmarkPermission();
                }}
                disabled={importing}
              >
                {t("settingsCancel")}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="outline"
            className="gap-2 border-moss-ink text-moss-ink hover:bg-wash"
            onClick={() => void previewBookmarks()}
            disabled={importing}
          >
            {importing ? <Loader2 size={16} className="animate-spin" /> : <Bookmark size={16} />}
            {t("settingsImportBookmarks")}
          </Button>
        )}
      </section>

      <section className="rounded-2xl border border-line bg-wash/30 p-8 shadow-sm">
        <div className="mb-2 flex items-center gap-2">
          <ShieldCheck size={20} className="text-moss-ink" />
          <h2 className="font-serif text-xl font-bold">{t("settingsStorageHeading")}</h2>
        </div>
        <p className="mb-6 text-sm leading-relaxed text-ink-soft">
          {t("settingsStorageLead")}{" "}
          {persisted === undefined
            ? ""
            : persisted
              ? t("settingsStorageGranted")
              : t("settingsStorageNotGranted")}
        </p>

        {usage && usage.quota > 0 && (
          <div className="space-y-2">
            <div className="flex justify-between text-[10px] font-bold uppercase tracking-wider text-ink-faint">
              <span>{t("settingsUsed")}</span>
              <span>{t("settingsUsedOf", usage.used.toFixed(1), usage.quota.toFixed(0))}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full border border-line bg-surface">
              <div
                className={`h-full ${usedFraction > 0.8 ? "bg-alert" : "bg-moss"}`}
                style={{ width: `${Math.min(100, usedFraction * 100)}%` }}
              />
            </div>
            {usedFraction > 0.8 && (
              <p className="text-[10px] font-bold text-alert-ink">{t("settingsStorageNearlyFull")}</p>
            )}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-line bg-surface/40 p-8">
        <h2 className="mb-4 font-serif text-xl font-bold">{t("settingsCaptureHeading")}</h2>
        <ConfirmBeforeSaveToggle />
        <PageTextToggle />
      </section>

      <section className="rounded-2xl border border-line bg-surface/40 p-8">
        <div className="mb-2 flex items-center gap-2">
          <Palette size={20} className="text-moss-ink" />
          <h2 className="font-serif text-xl font-bold">{t("settingsAppearanceHeading")}</h2>
        </div>
        <ThemeChoiceControl />
      </section>
    </div>
  );
}

/**
 * The switch that turns the scheduled export on.
 *
 * Two things make this more than a boolean. The permission has to be requested
 * before anything is awaited, because Chrome only honours the request while the
 * click that started it is still the current user gesture — the same rule the
 * bookmark import follows. And unlike the import, the permission is *kept*: the
 * export runs with nobody present, so handing it back after the first file
 * would break every run after it. Turning the switch off is what gives it back.
 *
 * Nothing here writes a file. The worker owns the schedule and the export, and
 * reacts to the stored value, so this stays a switch over one setting.
 */
function AutoBackupToggle() {
  const [enabled, setEnabled] = useState(AUTO_BACKUP_DEFAULT);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void readAutoBackup().then(setEnabled);
  }, []);

  const enable = async () => {
    if (typeof chrome === "undefined" || !chrome.permissions?.request) {
      toast.error(t("settingsOpenFromToolbarDownloads"));
      return;
    }

    let granted = false;
    try {
      granted = await chrome.permissions.request({ permissions: ["downloads"] });
    } catch (cause) {
      console.error("[Recall] Download permission request failed:", cause);
    }

    if (!granted) {
      toast.info(t("settingsNoDownloadPermission"));
      return;
    }

    setEnabled(true);
    await writeAutoBackup(true);
    toast.success(t("settingsAutoBackupOn"));
  };

  const disable = async () => {
    setEnabled(false);
    await writeAutoBackup(false);
    try {
      await chrome.permissions.remove({ permissions: ["downloads"] });
    } catch {
      // The setting is off either way, which is what stops the schedule.
    }
    toast.info(t("settingsAutoBackupOff"));
  };

  return (
    <>
      <div className="mb-6 flex items-center justify-between rounded-xl border border-line bg-wash/30 p-4">
        <div className="space-y-0.5 pr-6">
          <Label htmlFor="auto-backup" className="text-sm font-bold">
            {t("settingsAutoBackupLabel")}
          </Label>
          <p className="text-[10px] leading-relaxed text-ink-faint">
            {t("settingsAutoBackupHint", BACKUP_FOLDER, BACKUP_KEEP)}
          </p>
        </div>
        <Switch
          id="auto-backup"
          checked={enabled}
          disabled={busy}
          onCheckedChange={(checked) => {
            // Not awaited here on purpose: `enable` has to reach
            // `permissions.request` while this click is still the gesture.
            setBusy(true);
            void (checked ? enable() : disable()).finally(() => setBusy(false));
          }}
        />
      </div>

      <p className="text-xs leading-relaxed text-ink-soft">{t("settingsAutoBackupWarning")}</p>
    </>
  );
}

function ConfirmBeforeSaveToggle() {
  const [enabled, setEnabled] = useState(CONFIRM_BEFORE_SAVE_DEFAULT);

  useEffect(() => {
    void readConfirmBeforeSave().then(setEnabled);
  }, []);

  return (
    <div className="flex items-center justify-between rounded-xl border border-line bg-wash/30 p-4">
      <div className="space-y-0.5">
        <Label htmlFor="confirm-before-save" className="text-sm font-bold">
          {t("settingsConfirmLabel")}
        </Label>
        <p className="text-[10px] text-ink-faint">{t("settingsConfirmHint")}</p>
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

/**
 * The switch that lets a capture keep the page's text, and the one that takes
 * it back.
 *
 * Two controls in one block because an opt-in you cannot undo is not an opt-in.
 * Turning the switch off stops the next capture from reading a page; it does
 * nothing about the pages already read, and quietly deleting them from under a
 * toggle would be its own surprise. So the count is shown whenever there is
 * one, and forgetting is a second, deliberate click.
 *
 * The warning is not in a tooltip. It is the sentence the setting exists to be
 * read beside, and it says the three things that are true and not obvious: it
 * is the whole body, a page behind a login is a page, and it goes into every
 * export from here on.
 */
function PageTextToggle() {
  const [enabled, setEnabled] = useState(CAPTURE_PAGE_TEXT_DEFAULT);
  const [stored, setStored] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [forgetting, setForgetting] = useState(false);

  useEffect(() => {
    void readCapturePageText().then(setEnabled);
    // A failure here only costs the count, and the count is an offer to delete
    // something — so not showing it is the right way to be wrong.
    void repository
      .countPageText()
      .then(setStored)
      .catch(() => setStored(0));
  }, []);

  const forget = async () => {
    setForgetting(true);
    try {
      const removed = await repository.clearPageText();
      setStored(0);
      setConfirming(false);
      toast.success(plural(removed, "settingsPageTextForgotOne", "settingsPageTextForgotMany"));
    } catch {
      toast.error(t("settingsPageTextForgetFailed"));
    } finally {
      setForgetting(false);
    }
  };

  return (
    <>
      <div className="mt-6 flex items-center justify-between rounded-xl border border-line bg-wash/30 p-4">
        <div className="space-y-0.5 pr-6">
          <Label htmlFor="capture-page-text" className="text-sm font-bold">
            {t("settingsPageTextLabel")}
          </Label>
          <p className="text-[10px] leading-relaxed text-ink-faint">{t("settingsPageTextHint")}</p>
        </div>
        <Switch
          id="capture-page-text"
          checked={enabled}
          onCheckedChange={async (checked) => {
            setEnabled(checked);
            await writeCapturePageText(checked);
            toast.info(checked ? t("settingsPageTextOn") : t("settingsPageTextOff"));
          }}
        />
      </div>

      <p className="mt-4 text-xs leading-relaxed text-caution-ink">{t("settingsPageTextWarning")}</p>

      {stored > 0 && (
        <div className="mt-4 space-y-3 rounded-xl border border-caution-ink/30 bg-caution-wash p-4">
          <p className="text-xs text-ink">
            {plural(stored, "settingsPageTextStoredOne", "settingsPageTextStoredMany")}
          </p>
          {confirming ? (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                className="gap-2 bg-ember text-white hover:bg-ember-deep"
                onClick={() => void forget()}
                disabled={forgetting}
              >
                {forgetting ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                {t("settingsPageTextForgetConfirm")}
              </Button>
              <Button
                variant="ghost"
                className="text-ink-faint"
                onClick={() => setConfirming(false)}
                disabled={forgetting}
              >
                {t("settingsCancel")}
              </Button>
              <span className="text-[10px] text-caution-ink">{t("settingsPageTextForgetHint")}</span>
            </div>
          ) : (
            <Button
              variant="outline"
              className="gap-2 border-caution-ink/40 text-caution-ink hover:bg-caution-wash"
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={16} /> {t("settingsPageTextForget")}
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** What each choice is called, and what it does, in the order offered. */
const THEME_LABELS: Record<ThemeChoice, { name: MessageKey; hint: MessageKey }> = {
  system: { name: "settingsSchemeSystemName", hint: "settingsSchemeSystemHint" },
  light: { name: "settingsSchemeLightName", hint: "settingsSchemeLightHint" },
  dark: { name: "settingsSchemeDarkName", hint: "settingsSchemeDarkHint" },
};

/**
 * The colour scheme, as three choices rather than a switch.
 *
 * A radio group and not a toggle because "follow my browser" is a value of its
 * own: a two-state switch has nowhere to put it, and once anyone had touched
 * such a switch there would be no way back to following the system.
 *
 * Real `<input type="radio">` elements, so arrow keys move between them, the
 * group is one tab stop, and the focus ring comes from the browser. The visible
 * state is on the label, which is why every one of them carries a
 * `has-[:focus-visible]` ring as well as a checked style.
 */
function ThemeChoiceControl() {
  const { choice, setChoice, theme } = useTheme();

  return (
    <fieldset className="space-y-3">
      <legend className="mb-3 text-sm font-bold">
        {t("settingsSchemeLegend")}
        <span className="ml-2 font-normal text-ink-faint">
          {t(
            choice === "system" ? "settingsSchemeShowingSystem" : "settingsSchemeShowing",
            theme === "dark" ? t("settingsSchemeDark") : t("settingsSchemeLight"),
          )}
        </span>
      </legend>

      {THEME_CHOICES.map((option) => {
        const { name, hint } = THEME_LABELS[option];
        const active = choice === option;

        return (
          <label
            key={option}
            className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-moss-ink has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-paper ${
              active ? "border-moss-ink bg-wash" : "border-line hover:bg-wash/40"
            }`}
          >
            <input
              type="radio"
              name="theme-choice"
              value={option}
              checked={active}
              onChange={() => setChoice(option)}
              className="mt-0.5 h-4 w-4 accent-moss"
            />
            <span className="space-y-0.5">
              <span className="block text-sm font-bold">{t(name)}</span>
              <span className="block text-[10px] leading-relaxed text-ink-faint">{t(hint)}</span>
            </span>
          </label>
        );
      })}

      <p className="text-xs leading-relaxed text-ink-soft">{t("settingsSchemeFootnote")}</p>
    </fieldset>
  );
}
