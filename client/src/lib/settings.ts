// The few preferences that live in chrome.storage.local.
//
// They are here, rather than inline in the component that shows them, because
// a preference read in exactly one place is a preference that does nothing:
// that was finding L3. "Review before saving" had a switch, a label, a stored
// value and no reader — the popup never asked, so turning it off changed
// nothing at all. A control that lies about what it controls is worse than no
// control, because the user stops looking for the behaviour they thought they
// had configured.
//
// chrome.storage is also a boundary, if a shallow one: only this extension
// writes it, but a value left behind by an older build can be any shape, so
// each reader states what it will accept.

export const CONFIRM_BEFORE_SAVE = "confirmBeforeSave";

/**
 * On by default. A capture that writes to the library without showing what it
 * wrote is the surprising behaviour, so it is the one you opt into.
 */
export const CONFIRM_BEFORE_SAVE_DEFAULT = true;

export const AUTO_BACKUP = "autoBackup";

/**
 * Off by default, and this one is not a style choice.
 *
 * Turning it on writes an unencrypted copy of the whole library to disk, every
 * day, outside the profile — the one thing Recall otherwise never does. That is
 * worth having and it is not something to discover afterwards, so it waits for
 * a deliberate switch. The weekly reminder stays for everyone who leaves it off.
 */
export const AUTO_BACKUP_DEFAULT = false;

export const CAPTURE_PAGE_TEXT = "capturePageText";

/**
 * Off by default, and of the three switches in this file this is the one whose
 * default is a decision about what Recall is allowed to know.
 *
 * With it on, a capture stores up to 20 KB of the page's own readable text so
 * that a search can find the paragraph you remember rather than only the title.
 * On a page behind a login that text is the message, the figure or the private
 * document itself — the existing warning covers one paragraph of it, and this
 * makes that several orders of magnitude larger — and it goes into every export
 * from then on. Nobody should find that out afterwards, so it waits for a
 * switch thrown next to the sentence that says it.
 */
export const CAPTURE_PAGE_TEXT_DEFAULT = false;

const available = () => typeof chrome !== "undefined" && Boolean(chrome.storage?.local);

/**
 * One reader for both switches, because the fallbacks are the interesting part
 * and they were written twice the moment there were two of them. A value left
 * by an older build can be any shape, and a storage read can fail outright;
 * either way the answer is the default, which is the safe side of both
 * switches by construction.
 */
async function readBoolean(key: string, fallback: boolean): Promise<boolean> {
  if (!available()) return fallback;
  try {
    const stored = await chrome.storage.local.get(key);
    const value = stored?.[key];
    return typeof value === "boolean" ? value : fallback;
  } catch {
    return fallback;
  }
}

async function writeBoolean(key: string, value: boolean): Promise<void> {
  if (!available()) return;
  await chrome.storage.local.set({ [key]: value });
}

/** Whether the popup should hold the capture form open instead of saving at once. */
export function readConfirmBeforeSave(): Promise<boolean> {
  return readBoolean(CONFIRM_BEFORE_SAVE, CONFIRM_BEFORE_SAVE_DEFAULT);
}

export function writeConfirmBeforeSave(value: boolean): Promise<void> {
  return writeBoolean(CONFIRM_BEFORE_SAVE, value);
}

/** Whether the service worker should export the library to disk on a schedule. */
export function readAutoBackup(): Promise<boolean> {
  return readBoolean(AUTO_BACKUP, AUTO_BACKUP_DEFAULT);
}

/**
 * Turns the schedule on or off.
 *
 * Nothing here touches the alarm. The worker watches this value through
 * `chrome.storage.onChanged` and owns the schedule, so that the stored setting
 * and what is scheduled cannot disagree — including when the setting is
 * changed by something that is not the settings page, which is what happens
 * when the worker itself gives up after losing the download permission.
 */
export function writeAutoBackup(value: boolean): Promise<void> {
  return writeBoolean(AUTO_BACKUP, value);
}

/**
 * Whether a capture may keep the page's readable text.
 *
 * Read before the page is asked for anything, by the one path that can ask: the
 * content script extracts the body only when the message tells it to, so with
 * this off the text is never read, let alone stored. A storage read that fails
 * answers `false`, which is the only safe direction for this one.
 */
export function readCapturePageText(): Promise<boolean> {
  return readBoolean(CAPTURE_PAGE_TEXT, CAPTURE_PAGE_TEXT_DEFAULT);
}

export function writeCapturePageText(value: boolean): Promise<void> {
  return writeBoolean(CAPTURE_PAGE_TEXT, value);
}
