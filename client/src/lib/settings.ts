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

const available = () => typeof chrome !== "undefined" && Boolean(chrome.storage?.local);

/** Whether the popup should hold the capture form open instead of saving at once. */
export async function readConfirmBeforeSave(): Promise<boolean> {
  if (!available()) return CONFIRM_BEFORE_SAVE_DEFAULT;
  try {
    const stored = await chrome.storage.local.get(CONFIRM_BEFORE_SAVE);
    const value = stored?.[CONFIRM_BEFORE_SAVE];
    return typeof value === "boolean" ? value : CONFIRM_BEFORE_SAVE_DEFAULT;
  } catch {
    // A storage read that fails must not turn one-click saving on by accident.
    return CONFIRM_BEFORE_SAVE_DEFAULT;
  }
}

export async function writeConfirmBeforeSave(value: boolean): Promise<void> {
  if (!available()) return;
  await chrome.storage.local.set({ [CONFIRM_BEFORE_SAVE]: value });
}
