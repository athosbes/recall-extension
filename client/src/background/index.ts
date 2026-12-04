// Recall — background service worker.
//
// Runs the work that must outlive the popup: the "already saved" toolbar badge,
// context-menu captures, the backup reminder, the scheduled export, and
// area-screenshot capture (which cannot live in the popup, because clicking the
// page to drag closes the popup and tears down its message port).

import { t } from "@/lib/i18n";
import { clampText, createId, LIMITS, repository } from "@/lib/memory";
import { MEMORY_CHANGED_MESSAGE, onMemoryChanged } from "@/lib/events";
import { api, supportsRichNotifications } from "@/lib/platform";
import {
  AUTO_BACKUP_ALARM,
  AUTO_BACKUP_PERIOD_MINUTES,
  backupFilename,
  snapshotDataUrl,
  supersededBackups,
} from "@/lib/backup";
import { AUTO_BACKUP, readAutoBackup, writeAutoBackup } from "@/lib/settings";
import { defaultSuggestion, omniboxSuggestions } from "@/lib/omnibox";
import { searchMemory } from "@/lib/retrieval";
import { domainOf, normalizeUrl, safeHttpUrl } from "@/lib/url";
import { PENDING_SCREENSHOT_KEY, type PendingScreenshot } from "@/lib/pending-screenshot";
import type { MemoryResource } from "@/types/memory";

const SAVED_BADGE = "✓";
/**
 * The one colour in the extension that cannot be a token.
 *
 * `setBadgeBackgroundColor` takes a literal and the badge is drawn by the
 * browser on its own toolbar, not by this extension's CSS — and a service
 * worker has no `matchMedia` to ask which scheme the browser is in. So this
 * stays a hex value, matching `--moss` in the light scheme.
 */
const BADGE_COLOR = "#597c62";

const BACKUP_NOTIFICATION_ID = "recall-backup-reminder";
const SCREENSHOT_NOTIFICATION_ID = "recall-screenshot-ready";
const LINK_REFUSED_NOTIFICATION_ID = "recall-link-refused";
const AUTO_BACKUP_NOTIFICATION_ID = "recall-auto-backup-stopped";

/** Opens one of the extension's own pages in a new tab. */
function openExtensionPage(search = "") {
  return api.tabs.create({ url: api.runtime.getURL(`index.html${search}`) });
}

// --- install ----------------------------------------------------------------

function handleInstalled() {
  api.contextMenus.removeAll(() => {
    api.contextMenus.create({
      id: "recall-save-selection",
      title: t("menuSaveSelection"),
      contexts: ["selection"],
    });
    api.contextMenus.create({
      id: "recall-save-page",
      title: t("menuSavePage"),
      contexts: ["page"],
    });
    // Its own item, with its own id and its own wording. One entry registered
    // for both contexts read "Save this page" over a link and then saved the
    // page you were on — the menu and the handler agreed with each other and
    // both ignored what the user had right-clicked.
    api.contextMenus.create({
      id: "recall-save-link",
      title: t("menuSaveLink"),
      contexts: ["link"],
    });
    api.contextMenus.create({
      id: "recall-search-selection",
      title: t("menuSearchSelection"),
      contexts: ["selection"],
    });
  });

  api.alarms.create("backup-check", { periodInMinutes: 720 });
  // Chrome drops an extension's alarms when it updates, so the schedule has to
  // be put back rather than assumed. This is why "backup-check" is created
  // here and not once at install: the same applies to the export, with the
  // difference that it is only scheduled when the setting is on.
  void reconcileAutoBackup();
  void api.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
}

// --- "already saved" badge --------------------------------------------------

async function refreshBadge(tabId: number, url: string | undefined) {
  try {
    const existing = url ? await repository.findByUrl(url) : undefined;
    await api.action.setBadgeText({ tabId, text: existing ? SAVED_BADGE : "" });
    await api.action.setTitle({
      tabId,
      title: existing ? t("actionTitleSaved", existing.name) : t("actionTitle"),
    });
  } catch {
    // A tab can close between the lookup and the update; nothing to recover.
  }
}

function handleTabUpdated(tabId: number, changeInfo: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) {
  if (changeInfo.status === "complete" || changeInfo.url) {
    void refreshBadge(tabId, changeInfo.url ?? tab.url);
  }
}

async function handleTabActivated({ tabId }: chrome.tabs.OnActivatedInfo) {
  try {
    const tab = await api.tabs.get(tabId);
    await refreshBadge(tabId, tab.url);
  } catch {
    /* tab gone */
  }
}

/** Re-reads the badge for every tab the user can currently see. */
async function refreshVisibleBadges() {
  const tabs = await api.tabs.query({ active: true });
  for (const tab of tabs) {
    if (tab.id !== undefined) await refreshBadge(tab.id, tab.url);
  }
}

/**
 * Everything in this worker that is now out of date.
 *
 * Saving or deleting in any context should update the badge immediately rather
 * than waiting for the next navigation, and must not leave the address bar
 * searching a library that no longer exists.
 *
 * Two channels reach it, because neither covers both cases. `onMemoryChanged`
 * carries a change made in this worker — a context-menu capture. A change made
 * in the popup or the dashboard arrives as MEMORY_CHANGED_MESSAGE below, because
 * that one has to start this worker before it can tell it anything at all.
 * `register()` at the foot of this file subscribes the first of them.
 */
async function memoryChanged() {
  libraryCache = undefined;
  await refreshVisibleBadges();
}

// --- context menus ----------------------------------------------------------

/**
 * What a context-menu capture is about: the page in the tab, or a link on it.
 *
 * It is explicit because the two used to be conflated. The handler read
 * `tab.url` whatever had been right-clicked, so "save this link" saved the page
 * the link was sitting on — and the only way to notice was to go looking for
 * the link later and find the article it was mentioned in.
 */
interface CaptureTarget {
  url: string;
  /**
   * What the page calls itself. Empty for a link: Chrome hands an extension the
   * href and nothing else — not the anchor text — so the URL is the only name
   * this path has to offer.
   */
  title: string;
  /** Host the link was found on, when the target is a link. */
  foundOn?: string;
  selection?: string;
}

/**
 * The context-menu equivalent of `buildResourceDraft`.
 *
 * Same caps, for the same reason: the title and the selection are the page's
 * text, and this path has no form in front of it. Which is also why the record
 * is marked unreviewed — nobody saw it before it was written.
 */
function buildResource(target: CaptureTarget): MemoryResource {
  const now = new Date().toISOString();
  const domain = domainOf(target.url);
  const title = clampText(target.title || target.url, LIMITS.name);
  const selection = target.selection ? clampText(target.selection, LIMITS.description) : undefined;
  // A link saved this way arrives with a bare href for a name, so where it was
  // found is the only context there is — and it is the question the record
  // would otherwise leave unanswered six months later.
  const notes = [
    selection ? `Selected text: "${selection}"` : "",
    target.foundOn ? `Link found on ${target.foundOn}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    id: createId("res"),
    name: title,
    type: "page",
    url: target.url || undefined,
    normalizedUrl: normalizeUrl(target.url),
    description: clampText(target.title, LIMITS.description),
    whenToRemember: [],
    concepts: [],
    tags: domain ? [domain.split(".")[0]] : [],
    collectionIds: [],
    notes,
    reviewed: false,
    source: {
      title: clampText(target.title, LIMITS.name),
      url: target.url,
      domain,
      selection,
      savedAt: now,
    },
    createdAt: now,
    updatedAt: now,
    viewCount: 0,
  };
}

/** Saves a target, merging into the existing record when it is already known. */
async function capture(target: CaptureTarget) {
  if (!target.url) return;
  const existing = await repository.findByUrl(target.url);

  if (existing) {
    // Appending to a record that is already there, so the cap applies to the
    // result as well as to the piece: this path can be taken repeatedly on
    // the same entry. `reviewed` is carried over untouched — a page cannot
    // promote its own record by being saved again, or demote one of yours.
    const note = target.selection
      ? `Selected text: "${clampText(target.selection, LIMITS.description)}"`
      : "";
    await repository.putResource({
      ...existing,
      notes: clampText(
        note && !existing.notes.includes(note)
          ? [existing.notes, note].filter(Boolean).join("\n\n")
          : existing.notes,
        LIMITS.notes,
      ),
    });
    return;
  }

  await repository.putResource(buildResource(target));
  await bumpCaptureCount();
}

function handleMenuClick(info: chrome.contextMenus.OnClickData, tab: chrome.tabs.Tab | undefined) {
  if (info.menuItemId === "recall-search-selection") {
    void api.tabs.create({
      url: api.runtime.getURL(`index.html?q=${encodeURIComponent(info.selectionText ?? "")}`),
    });
    return;
  }

  // Before the tab is consulted at all: a link is saved from `info`, and this
  // path works whether or not the browser hands us the tab it was clicked in.
  if (info.menuItemId === "recall-save-link") {
    // Checked here rather than at the sink. Every other field on this record is
    // ours, but an href is written by the page: "javascript:", "mailto:" and
    // application schemes all reach a handler if anything later opens them, and
    // none of them is a page you could return to anyway.
    const url = safeHttpUrl(info.linkUrl);
    if (!url) {
      void notify(LINK_REFUSED_NOTIFICATION_ID, t("notifyLinkRefusedTitle"), t("notifyLinkRefusedBody"));
      return;
    }
    void capture({ url, title: "", foundOn: domainOf(info.pageUrl) || undefined });
    return;
  }

  if (!tab?.url) return;

  if (info.menuItemId === "recall-save-selection") {
    void capture({ url: tab.url, title: tab.title ?? "", selection: info.selectionText });
  } else if (info.menuItemId === "recall-save-page") {
    void capture({ url: tab.url, title: tab.title ?? "" });
  }
}

// --- address bar ------------------------------------------------------------

/**
 * The library, held between keystrokes.
 *
 * The address bar fires on every character typed, and every firing ranks the
 * whole library. Reading it once per keystroke only became affordable when the
 * screenshots and the vectors moved out of the row, and it is still worth not
 * doing six times for one word. Dropped by `memoryChanged` above, so a page
 * saved while the bar is open is in the next result.
 */
let libraryCache: Promise<MemoryResource[]> | undefined;

function library() {
  if (!libraryCache) libraryCache = repository.listResources();
  return libraryCache;
}

/**
 * The last thing typed into the address bar after the keyword.
 *
 * Enter hands back the suggestion's `content` — the page's address — and not
 * what was typed to find it, so the words have to be kept here or the visit
 * goes into the history with no query against it. Which is the one fact that
 * history is for: what you were looking for when this page answered it.
 */
let lastQuery = "";

function handleInputChanged(text: string, suggest: (suggestions: chrome.omnibox.SuggestResult[]) => void) {
  void (async () => {
    // Set rather than left to the manifest's `%s`: the default line quotes the
    // query back, and the query is text somebody typed into a markup sink.
    api.omnibox.setDefaultSuggestion({ description: defaultSuggestion(text) });

    const query = text.trim();
    lastQuery = query;
    if (!query) {
      suggest([]);
      return;
    }

    try {
      const results = await searchMemory(
        await library(),
        query,
        (ids) => repository.getEmbeddings(ids),
        // The address bar fires per character and this walks every stored page
        // body, which is why `searchMemory` refuses to look at one for a query
        // shorter than four characters: the early keystrokes of every query
        // cost a transaction, not a scan.
        (score) => repository.scanPageText(score),
      );
      suggest(omniboxSuggestions(results));
    } catch (error) {
      // The address bar is mid-keystroke; there is nowhere to show an error.
      console.error("[Recall] Could not search from the address bar:", error);
      suggest([]);
    }
  })();
}

/**
 * What enter does: open the page a suggestion stands for, or search for the
 * words that were typed.
 *
 * `text` is whichever of the two happened — the `content` of the suggestion the
 * user picked, which is a page address, or the raw query if they pressed enter
 * on the default line. The address is checked before anything opens it, like
 * every other address in Recall: this one comes from a record, and a record can
 * have come from an imported file.
 */
async function openFromAddressBar(text: string, disposition: `${chrome.omnibox.OnInputEnteredDisposition}`) {
  const url = safeHttpUrl(text);

  if (!url) {
    await openExtensionPage(`?q=${encodeURIComponent(text.trim())}`);
    return;
  }

  // Opening a saved page from the address bar is opening it from the library,
  // so it counts the same way: the ranking is built on what gets used.
  const saved = await repository.findByUrl(url);
  if (saved) await repository.recordResourceView(saved.id, lastQuery);

  // The disposition is the user's: ctrl-enter and alt-enter mean something.
  if (disposition === "currentTab") await api.tabs.update({ url });
  else await api.tabs.create({ url, active: disposition === "newForegroundTab" });
}

// --- area screenshot --------------------------------------------------------

interface SelectedArea {
  x: number;
  y: number;
  width: number;
  height: number;
  devicePixelRatio: number;
}

async function ensureContentScript(tabId: number) {
  try {
    await api.tabs.sendMessage(tabId, { type: "RECALL_PING" });
  } catch {
    await api.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  }
}

/**
 * Decodes a base64 data URL without going through `fetch`.
 *
 * `fetch(dataUrl)` was the only network call anywhere in Recall, and it was the
 * reason the manifest could not simply say `connect-src 'none'`. Doing the
 * decode by hand costs six lines and buys a guarantee the platform enforces
 * instead of one a reviewer has to keep re-checking: with no connect-src at all,
 * code that tries to call out does not fail review, it fails to run.
 */
function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("Malformed image data.");
  const type = /^data:([^;,]+)/.exec(dataUrl)?.[1] ?? "image/png";
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

/**
 * Crops the visible-tab capture to the selected region. `captureVisibleTab`
 * returns an image in device pixels while the selection rectangle is measured in
 * CSS pixels, so the ratio has to be applied here or the crop lands in the wrong
 * place on any HiDPI screen.
 */
async function cropDataUrl(dataUrl: string, area: SelectedArea): Promise<string> {
  const bitmap = await createImageBitmap(dataUrlToBlob(dataUrl));

  const ratio = area.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(area.width * ratio));
  const height = Math.max(1, Math.round(area.height * ratio));
  const left = Math.max(0, Math.round(area.x * ratio));
  const top = Math.max(0, Math.round(area.y * ratio));

  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create a drawing surface.");
  context.drawImage(bitmap, left, top, width, height, 0, 0, width, height);
  bitmap.close();

  const blob = await canvas.convertToBlob({ type: "image/png" });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:image/png;base64,${btoa(binary)}`;
}

/** The tab in front of the user, resolved here rather than taken on trust. */
async function activeTab() {
  const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function runAreaCapture() {
  const tab = await activeTab();
  if (tab?.id === undefined) return { success: false as const, error: t("errorNoActiveTab") };

  await ensureContentScript(tab.id);
  const selection = (await api.tabs.sendMessage(tab.id, { type: "START_AREA_SELECTION" })) as
    { success: true; area: SelectedArea } | { success: false; error: string };

  if (!selection?.success) return { success: false as const, error: selection?.error ?? t("errorCancelled") };

  // The drag lasts as long as the user takes, and `captureVisibleTab` photographs
  // whichever tab is in front *now* — so without this check, switching tabs
  // mid-selection produces a screenshot of a page the user never selected,
  // cropped to coordinates measured on a different one.
  const stillThere = await activeTab();
  if (stillThere?.id !== tab.id) {
    return { success: false as const, error: t("errorTabChanged") };
  }

  const dataUrl = await api.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  const cropped = await cropDataUrl(dataUrl, selection.area);

  // The crop travels with its origin, so the popup can refuse to attach it to
  // anything else. See lib/pending-screenshot.ts for why that matters.
  const pending: PendingScreenshot = {
    dataUrl: cropped,
    tabId: tab.id,
    normalizedUrl: normalizeUrl(tab.url),
    domain: domainOf(tab.url) || "another page",
    capturedAt: Date.now(),
  };
  await api.storage.session.set({ [PENDING_SCREENSHOT_KEY]: pending });
  return { success: true as const };
}

/**
 * True only for messages from one of the extension's own pages.
 *
 * Nothing can reach this listener today: there is no `externally_connectable`,
 * so neither web pages nor other extensions can post to it. The check is here
 * because of what the handler does — inject a script into a tab and photograph
 * it — which makes this listener the amplifier that would turn any future
 * scripting hole in the popup or dashboard into "screenshot any tab". A content
 * script passes the `id` check (it runs with this extension's id) and fails this
 * one, because its `url` is the page it was injected into.
 */
function fromExtensionPage(sender: chrome.runtime.MessageSender) {
  return sender.id === api.runtime.id && (sender.url ?? "").startsWith(api.runtime.getURL(""));
}

function handleRuntimeMessage(
  request: { type?: string } | undefined,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
) {
  if (request?.type === MEMORY_CHANGED_MESSAGE) {
    // Only a badge refresh, and gated anyway: a content script carries this
    // extension's id too, and the point of a listener that starts the worker is
    // that it is reachable.
    if (fromExtensionPage(sender)) void memoryChanged();
    return false;
  }

  if (request?.type === "START_AREA_CAPTURE") {
    if (!fromExtensionPage(sender)) {
      // Answered synchronously, so the channel can close straight away.
      sendResponse({ success: false, error: t("errorNotAllowed") });
      return false;
    }
    void (async () => {
      try {
        const result = await runAreaCapture();
        if (result.success) {
          // The popup closed the moment the user clicked the page, so tell them
          // the crop is waiting rather than dropping it silently.
          try {
            await api.action.openPopup();
          } catch {
            await notify(SCREENSHOT_NOTIFICATION_ID, t("notifyScreenshotTitle"), t("notifyScreenshotBody"));
          }
        }
        sendResponse(result);
      } catch (error) {
        sendResponse({ success: false, error: String(error) });
      }
    })();
    return true;
  }
  return undefined;
}

// --- backup reminder --------------------------------------------------------

async function bumpCaptureCount() {
  const { capturesSinceBackup } = await api.storage.local.get("capturesSinceBackup");
  const count = typeof capturesSinceBackup === "number" ? capturesSinceBackup : 0;
  await api.storage.local.set({ capturesSinceBackup: count + 1 });
}

/**
 * One notification, in whatever shape the running browser accepts.
 *
 * `rich` is the half not every engine has. Chrome's `NotificationOptions` has
 * ten fields; Firefox implements four — `type`, `title`, `message`, `iconUrl` —
 * and rejects the call outright on an unexpected property rather than ignoring
 * it, so sending `priority` there loses the whole notification, button or no
 * button. The split is by field rather than by engine: everything below the
 * spread is what both have, everything in `rich` is what one of them does, and
 * `supportsRichNotifications` decides which browser is being talked to.
 */
function notify(
  id: string,
  title: string,
  message: string,
  rich: chrome.notifications.NotificationOptions = {},
) {
  // The id is explicit so the click handler below knows where to send you.
  // Without it Chrome assigns a random one and a click has nowhere to go.
  return api.notifications.create(id, {
    type: "basic",
    iconUrl: api.runtime.getURL("icons/icon-128.png"),
    title,
    message,
    ...(supportsRichNotifications() ? { priority: 1, ...rich } : {}),
  });
}

/**
 * Makes the notifications actionable. A reminder you cannot click is just
 * nagging, so clicking the body — or its button — opens the page that lets you
 * act on it.
 */
async function handleNotificationClick(notificationId: string) {
  await api.notifications.clear(notificationId);

  if (notificationId === BACKUP_NOTIFICATION_ID || notificationId === AUTO_BACKUP_NOTIFICATION_ID) {
    await openExtensionPage("?tab=settings");
    return;
  }

  if (notificationId === SCREENSHOT_NOTIFICATION_ID) {
    // The crop is waiting in session storage for the popup to collect it.
    // openPopup may refuse outside a user gesture — always on Firefox before
    // 149, and on Chrome depending on how the notification was reached — so
    // fall back to the library rather than treating the refusal as an error.
    try {
      await api.action.openPopup();
    } catch {
      await openExtensionPage();
    }
  }
}

async function handleAlarm(alarm: chrome.alarms.Alarm) {
  if (alarm.name === AUTO_BACKUP_ALARM) {
    await runScheduledBackup();
    return;
  }
  if (alarm.name !== "backup-check") return;

  const { lastBackupDate, capturesSinceBackup } = await api.storage.local.get([
    "lastBackupDate",
    "capturesSinceBackup",
  ]);
  const captures = typeof capturesSinceBackup === "number" ? capturesSinceBackup : 0;
  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  const staleByDate = typeof lastBackupDate === "number" && Date.now() - lastBackupDate > sevenDays;
  const staleByCount = captures >= 50;

  if (!staleByDate && !staleByCount) return;

  await notify(
    BACKUP_NOTIFICATION_ID,
    t("notifyBackupTitle"),
    staleByCount ? t("notifyBackupByCount", captures) : t("notifyBackupByDate"),
    {
      buttons: [{ title: t("notifyBackupButton") }],
      // A reminder worth acting on should wait rather than auto-dismiss.
      requireInteraction: true,
    },
  );
}

// --- scheduled backup -------------------------------------------------------

/**
 * Brings the alarm into line with the stored setting.
 *
 * The setting is the single source of truth and this is the only thing that
 * schedules or unschedules, which is what makes "turning it off leaves nothing
 * scheduled" true however it was turned off — from the settings page, from
 * another window's settings page, or by this worker giving up below.
 */
async function reconcileAutoBackup(): Promise<boolean> {
  const enabled = await readAutoBackup();
  if (enabled) api.alarms.create(AUTO_BACKUP_ALARM, { periodInMinutes: AUTO_BACKUP_PERIOD_MINUTES });
  else await api.alarms.clear(AUTO_BACKUP_ALARM);
  return enabled;
}

/**
 * Deletes the backups this feature wrote that are past the keep count.
 *
 * Only ever its own files, matched on folder and name, and only after a new one
 * has landed — see `lib/backup.ts` for why that matching is strict. Each
 * removal is attempted on its own: a file the user has already moved or deleted
 * makes `removeFile` reject, and that is not a reason to leave the rest.
 */
async function pruneOldBackups() {
  const items = await api.downloads.search({});
  for (const id of supersededBackups(items)) {
    try {
      await api.downloads.removeFile(id);
    } catch {
      // Already gone from disk. Erasing the record below is still right.
    }
    try {
      await api.downloads.erase({ id });
    } catch {
      // Chrome kept the row. Harmless: the next run will try again.
    }
  }
}

/**
 * One scheduled export.
 *
 * Re-reads the setting rather than trusting the alarm, because an alarm that
 * fires after the setting went off is a copy of the library written to disk by
 * something the user switched off — the exact surprise this feature has to not
 * produce.
 *
 * The permission check is the other half of that. `downloads` is optional, the
 * user can revoke it in `chrome://extensions` at any time, and this runs with
 * nobody present to ask. So a missing permission turns the setting off and says
 * so once, rather than failing quietly every day.
 */
async function runScheduledBackup() {
  if (!(await readAutoBackup())) {
    await api.alarms.clear(AUTO_BACKUP_ALARM);
    return;
  }

  if (!(await api.permissions.contains({ permissions: ["downloads"] }))) {
    await writeAutoBackup(false);
    await api.alarms.clear(AUTO_BACKUP_ALARM);
    await notify(
      AUTO_BACKUP_NOTIFICATION_ID,
      t("notifyAutoBackupStoppedTitle"),
      t("notifyAutoBackupStoppedBody"),
      { buttons: [{ title: t("notifyBackupButton") }], requireInteraction: true },
    );
    return;
  }

  try {
    const snapshot = await repository.exportSnapshot();
    await api.downloads.download({
      url: snapshotDataUrl(snapshot),
      filename: backupFilename(new Date()),
      conflictAction: "uniquify",
      // Never a dialog. A scheduled job cannot answer one, and a save-as box
      // appearing on its own would be the worst version of this feature.
      saveAs: false,
    });

    // The same two keys the manual export writes, so the reminder and the
    // "last backup" line in settings count a scheduled file as a backup. They
    // did not before, and the result was a nag about backing up addressed to
    // the one person who had automated it.
    await api.storage.local.set({ lastBackupDate: Date.now(), capturesSinceBackup: 0 });

    await pruneOldBackups();
  } catch (cause) {
    console.error("[Recall] The scheduled backup failed:", cause);
    await notify(AUTO_BACKUP_NOTIFICATION_ID, t("notifyBackupFailedTitle"), t("notifyBackupFailedBody"), {
      buttons: [{ title: t("notifyBackupButton") }],
    });
  }
}

/**
 * Watches the setting itself instead of waiting to be told.
 *
 * A message from the settings page would do the same job on the happy path and
 * miss every other one: a second options tab, or this worker turning the
 * setting off. Storage is where the value lives, so storage is what to watch.
 */
async function handleStorageChanged(changes: Record<string, chrome.storage.StorageChange>, area: string) {
  if (area !== "local" || !(AUTO_BACKUP in changes)) return;

  // Turning it on exports immediately. Waiting up to a day for the first file
  // would mean a switch that appears to do nothing, and the reassurance people
  // want from this is seeing the file.
  if (await reconcileAutoBackup()) await runScheduledBackup();
}

// --- registration -----------------------------------------------------------

/**
 * Attaches every listener above.
 *
 * MV3 requires them to be attached synchronously on the worker's first run, so
 * this used to be eleven `addListener` calls scattered down the file at module
 * scope — which is why nothing in here could be imported without a browser
 * around it, and why today's link fix shipped with no test. Naming the set
 * changes nothing about when it happens in the extension; it means a test can
 * start a worker on purpose against the double in `client/src/test/chrome.ts`,
 * once per case, and know it is driving the same listeners Chrome would.
 *
 * Returns the one subscription that is not a Chrome event, so a test can detach
 * it between cases. The worker never calls it: these listeners live exactly as
 * long as the worker does.
 */
export function register(): () => void {
  api.runtime.onInstalled.addListener(handleInstalled);

  api.tabs.onUpdated.addListener(handleTabUpdated);
  api.tabs.onActivated.addListener((activeInfo) => void handleTabActivated(activeInfo));

  api.contextMenus.onClicked.addListener(handleMenuClick);
  api.runtime.onMessage.addListener(handleRuntimeMessage);

  api.notifications.onClicked.addListener((notificationId) => {
    void handleNotificationClick(notificationId);
  });
  // Optional because a browser with no notification buttons has no event for
  // one being clicked, and Firefox is that browser. Same gap as the `rich`
  // fields in `notify`, seen from the listening end.
  api.notifications.onButtonClicked?.addListener((notificationId) => {
    void handleNotificationClick(notificationId);
  });

  api.omnibox.onInputChanged.addListener(handleInputChanged);
  api.omnibox.onInputEntered.addListener((text, disposition) => {
    void openFromAddressBar(text, disposition);
  });

  api.alarms.onAlarm.addListener((alarm) => void handleAlarm(alarm));

  api.storage.onChanged.addListener((changes, area) => void handleStorageChanged(changes, area));

  // Saving or deleting in any context should drop the cached library and update
  // the badge immediately rather than waiting for the next navigation. This is
  // the in-worker channel of the two `memoryChanged` documents.
  return onMemoryChanged(() => void memoryChanged());
}

// A service worker is started by being loaded: there is no other entry point,
// and the listeners have to exist by the time this first run returns. The guard
// is for the only other context that loads this file — a test, which has no
// extension API yet at import and calls `register()` itself.
if (api.runtime?.id) register();
