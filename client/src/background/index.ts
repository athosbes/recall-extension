// Recall — background service worker.
//
// Runs the work that must outlive the popup: the "already saved" toolbar badge,
// context-menu captures, the backup reminder, and area-screenshot capture (which
// cannot live in the popup, because clicking the page to drag closes the popup
// and tears down its message port).

import { clampText, createId, LIMITS, repository } from "@/lib/memory";
import { onMemoryChanged } from "@/lib/events";
import { domainOf, normalizeUrl } from "@/lib/url";
import { PENDING_SCREENSHOT_KEY, type PendingScreenshot } from "@/lib/pending-screenshot";
import type { MemoryResource } from "@/types/memory";

const SAVED_BADGE = "✓";
const BADGE_COLOR = "#597c62";

const BACKUP_NOTIFICATION_ID = "recall-backup-reminder";
const SCREENSHOT_NOTIFICATION_ID = "recall-screenshot-ready";

/** Opens one of the extension's own pages in a new tab. */
function openExtensionPage(search = "") {
  return chrome.tabs.create({ url: chrome.runtime.getURL(`index.html${search}`) });
}

// --- install ----------------------------------------------------------------

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "recall-save-selection",
      title: "Save selection to Recall",
      contexts: ["selection"],
    });
    chrome.contextMenus.create({
      id: "recall-save-page",
      title: "Save this page to Recall",
      contexts: ["page", "link"],
    });
    chrome.contextMenus.create({
      id: "recall-search-selection",
      title: "Search Recall for “%s”",
      contexts: ["selection"],
    });
  });

  chrome.alarms.create("backup-check", { periodInMinutes: 720 });
  void chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
});

// --- "already saved" badge --------------------------------------------------

async function refreshBadge(tabId: number, url: string | undefined) {
  try {
    const existing = url ? await repository.findByUrl(url) : undefined;
    await chrome.action.setBadgeText({ tabId, text: existing ? SAVED_BADGE : "" });
    await chrome.action.setTitle({
      tabId,
      title: existing ? `Already in Recall — ${existing.name}` : "Capture to Recall",
    });
  } catch {
    // A tab can close between the lookup and the update; nothing to recover.
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" || changeInfo.url) {
    void refreshBadge(tabId, changeInfo.url ?? tab.url);
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    await refreshBadge(tabId, tab.url);
  } catch {
    /* tab gone */
  }
});

// Saving or deleting in any context should update the badge immediately rather
// than waiting for the next navigation.
onMemoryChanged(() => {
  void (async () => {
    const tabs = await chrome.tabs.query({ active: true });
    for (const tab of tabs) {
      if (tab.id !== undefined) await refreshBadge(tab.id, tab.url);
    }
  })();
});

// --- context menus ----------------------------------------------------------

/**
 * The context-menu equivalent of `buildResourceDraft`.
 *
 * Same caps, for the same reason: the title and the selection are the page's
 * text, and this path has no form in front of it. Which is also why the record
 * is marked unreviewed — nobody saw it before it was written.
 */
function buildResource(
  tab: chrome.tabs.Tab,
  overrides: Partial<MemoryResource> & { selection?: string },
): MemoryResource {
  const now = new Date().toISOString();
  const url = tab.url ?? "";
  const domain = domainOf(url);
  const title = clampText(overrides.name ?? tab.title ?? url, LIMITS.name);
  const selection = overrides.selection ? clampText(overrides.selection, LIMITS.description) : undefined;
  return {
    id: createId("res"),
    name: title,
    type: "page",
    url: url || undefined,
    normalizedUrl: normalizeUrl(url),
    description: clampText(overrides.description ?? tab.title ?? "", LIMITS.description),
    whenToRemember: [],
    concepts: [],
    tags: domain ? [domain.split(".")[0]] : [],
    collectionIds: [],
    notes: selection ? `Selected text: "${selection}"` : "",
    reviewed: false,
    source: {
      title: clampText(tab.title ?? "", LIMITS.name),
      url,
      domain,
      selection,
      savedAt: now,
    },
    feedback: { useful: 0, veryUseful: 0, notUseful: 0 },
    createdAt: now,
    updatedAt: now,
    viewCount: 0,
  };
}

/** Saves the tab, merging into the existing record when the page is already known. */
async function captureTab(tab: chrome.tabs.Tab, selection?: string) {
  if (!tab.url) return;
  const existing = await repository.findByUrl(tab.url);

  if (existing) {
    // Appending to a record that is already there, so the cap applies to the
    // result as well as to the piece: this path can be taken repeatedly on
    // the same entry. `reviewed` is carried over untouched — a page cannot
    // promote its own record by being saved again, or demote one of yours.
    const note = selection ? `Selected text: "${clampText(selection, LIMITS.description)}"` : "";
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

  await repository.putResource(buildResource(tab, { selection }));
  await bumpCaptureCount();
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab) return;

  if (info.menuItemId === "recall-save-selection") {
    void captureTab(tab, info.selectionText);
  } else if (info.menuItemId === "recall-save-page") {
    void captureTab(tab);
  } else if (info.menuItemId === "recall-search-selection") {
    void chrome.tabs.create({
      url: chrome.runtime.getURL(`index.html?q=${encodeURIComponent(info.selectionText ?? "")}`),
    });
  }
});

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
    await chrome.tabs.sendMessage(tabId, { type: "RECALL_PING" });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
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
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function runAreaCapture() {
  const tab = await activeTab();
  if (tab?.id === undefined) return { success: false as const, error: "No active tab to capture." };

  await ensureContentScript(tab.id);
  const selection = (await chrome.tabs.sendMessage(tab.id, { type: "START_AREA_SELECTION" })) as
    { success: true; area: SelectedArea } | { success: false; error: string };

  if (!selection?.success) return { success: false as const, error: selection?.error ?? "Cancelled" };

  // The drag lasts as long as the user takes, and `captureVisibleTab` photographs
  // whichever tab is in front *now* — so without this check, switching tabs
  // mid-selection produces a screenshot of a page the user never selected,
  // cropped to coordinates measured on a different one.
  const stillThere = await activeTab();
  if (stillThere?.id !== tab.id) {
    return { success: false as const, error: "The tab changed before the screenshot was taken." };
  }

  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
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
  await chrome.storage.session.set({ [PENDING_SCREENSHOT_KEY]: pending });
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
  return sender.id === chrome.runtime.id && (sender.url ?? "").startsWith(chrome.runtime.getURL(""));
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request?.type === "START_AREA_CAPTURE") {
    if (!fromExtensionPage(sender)) {
      // Answered synchronously, so the channel can close straight away.
      sendResponse({ success: false, error: "Not allowed." });
      return false;
    }
    void (async () => {
      try {
        const result = await runAreaCapture();
        if (result.success) {
          // The popup closed the moment the user clicked the page, so tell them
          // the crop is waiting rather than dropping it silently.
          try {
            await chrome.action.openPopup();
          } catch {
            await notify(
              SCREENSHOT_NOTIFICATION_ID,
              "Screenshot ready",
              "Click here to attach it to your capture.",
            );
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
});

// --- backup reminder --------------------------------------------------------

async function bumpCaptureCount() {
  const { capturesSinceBackup } = await chrome.storage.local.get("capturesSinceBackup");
  const count = typeof capturesSinceBackup === "number" ? capturesSinceBackup : 0;
  await chrome.storage.local.set({ capturesSinceBackup: count + 1 });
}

function notify(
  id: string,
  title: string,
  message: string,
  options: chrome.notifications.NotificationOptions = {},
) {
  // The id is explicit so the click handler below knows where to send you.
  // Without it Chrome assigns a random one and a click has nowhere to go.
  return chrome.notifications.create(id, {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
    title,
    message,
    priority: 1,
    ...options,
  });
}

/**
 * Makes the notifications actionable. A reminder you cannot click is just
 * nagging, so clicking the body — or its button — opens the page that lets you
 * act on it.
 */
async function handleNotificationClick(notificationId: string) {
  await chrome.notifications.clear(notificationId);

  if (notificationId === BACKUP_NOTIFICATION_ID) {
    await openExtensionPage("?tab=settings");
    return;
  }

  if (notificationId === SCREENSHOT_NOTIFICATION_ID) {
    // The crop is waiting in session storage for the popup to collect it.
    // openPopup may refuse outside a user gesture, so fall back to the library.
    try {
      await chrome.action.openPopup();
    } catch {
      await openExtensionPage();
    }
  }
}

chrome.notifications.onClicked.addListener((notificationId) => {
  void handleNotificationClick(notificationId);
});

chrome.notifications.onButtonClicked.addListener((notificationId) => {
  void handleNotificationClick(notificationId);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== "backup-check") return;

  const { lastBackupDate, capturesSinceBackup } = await chrome.storage.local.get([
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
    "Recall: backup reminder",
    staleByCount
      ? `${captures} pages saved since your last backup. Click here to export one.`
      : "It has been a week since your last backup. Click here to export one.",
    {
      buttons: [{ title: "Open backup settings" }],
      // A reminder worth acting on should wait rather than auto-dismiss.
      requireInteraction: true,
    },
  );
});
