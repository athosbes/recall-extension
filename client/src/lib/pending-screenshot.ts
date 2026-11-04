// The hand-off of an area screenshot from the service worker to the popup.
//
// Clicking the page to drag closes the popup and tears down its message port,
// so the crop cannot be returned to the caller that asked for it. It is left in
// session storage instead and collected when the popup next opens.
//
// That queue used to be a bare data URL under one key, with no record of where
// it came from, and the popup attached whatever it found to whatever draft it
// happened to be building. The two ways that goes wrong are not hypothetical:
//
//   - `chrome.action.openPopup()` refuses outside a user gesture, so the crop
//     often waits behind a notification the user may ignore.
//   - the popup read the queue *after* returning early for an already-saved
//     page, so a crop taken on a page you had saved was never consumed at all
//     and stayed queued for the next page you captured.
//
// Either way a screenshot of an authenticated page — webmail, a bank, a private
// repository — could end up filed under an unrelated bookmark and then sent out
// in the next plaintext backup, with nothing on screen saying the image came
// from somewhere else. So the crop now travels with the tab and page it was
// taken from, and is only attached to that page.

import { safeImageDataUrl } from "@/lib/url";

export const PENDING_SCREENSHOT_KEY = "pendingScreenshot";

/**
 * How long a crop stays collectable.
 *
 * Long enough for the notification path — take the crop, miss the popup, read
 * the notification, click it — and short enough that an uncollected one does not
 * sit in session storage for the rest of the browser session waiting to surprise
 * someone.
 */
export const PENDING_SCREENSHOT_TTL = 10 * 60 * 1000;

export interface PendingScreenshot {
  dataUrl: string;
  tabId: number;
  /** Canonical URL of the page it was taken from; the thing we match on. */
  normalizedUrl: string;
  /** Shown to the user, so a crop that cannot be attached can still be named. */
  domain: string;
  capturedAt: number;
}

export type PendingScreenshotMatch =
  /** Nothing queued, or nothing we are willing to read. */
  | { status: "none" }
  /** Queued but stale; the caller should discard it. */
  | { status: "expired" }
  /** Queued for a different page; the caller should leave it and say so. */
  | { status: "elsewhere"; domain: string }
  | { status: "ready"; dataUrl: string; domain: string };

/**
 * Decides what the popup may do with whatever is in the queue.
 *
 * Pure, and separate from the storage call, because the rule is the part worth
 * testing: it is what stands between a crop and the wrong record.
 */
export function matchPendingScreenshot(
  value: unknown,
  page: { tabId?: number; normalizedUrl: string; now?: number },
): PendingScreenshotMatch {
  if (!value || typeof value !== "object") return { status: "none" };
  const pending = value as Partial<PendingScreenshot>;

  // The worker wrote this, but it is read back through storage, so it is checked
  // like anything else that crosses a boundary.
  const dataUrl = safeImageDataUrl(pending.dataUrl);
  if (!dataUrl || typeof pending.tabId !== "number" || typeof pending.capturedAt !== "number") {
    return { status: "none" };
  }

  const domain = typeof pending.domain === "string" ? pending.domain : "another page";
  if ((page.now ?? Date.now()) - pending.capturedAt > PENDING_SCREENSHOT_TTL) {
    return { status: "expired" };
  }

  // Both have to agree. The tab id alone would match after that tab navigated
  // somewhere else, and the URL alone would match the same page open in a
  // second tab — which is still not the window the user was looking at.
  const sameTab = page.tabId !== undefined && page.tabId === pending.tabId;
  const samePage = Boolean(page.normalizedUrl) && page.normalizedUrl === pending.normalizedUrl;
  if (!sameTab || !samePage) return { status: "elsewhere", domain };

  return { status: "ready", dataUrl, domain };
}
