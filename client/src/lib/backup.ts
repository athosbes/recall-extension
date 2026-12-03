// The scheduled export — everything about it that can be decided without a browser.
//
// This is the first thing Recall writes outside its own profile, so the rules
// are here, in one file, with tests: what the file is called, how its bytes are
// built, and which of the files it has already written may be deleted.
//
// Two of those three are not what you would guess from the outside.
//
// The folder is not the user's choice. `chrome.downloads` can only write
// somewhere under the browser's own download directory, and the one API that
// does let someone pick a folder — `showDirectoryPicker` — hands back a handle
// that needs a document and a fresh user gesture to use again. A backup that
// has to ask permission every day is not a scheduled backup, so the price of
// running unattended is a fixed subfolder of Downloads.
//
// The bytes are a data URL rather than a blob URL, because a service worker
// cannot make a blob URL: Chrome does not expose `URL.createObjectURL` for a
// Blob there, the object it would name has no document to belong to. A data URL
// costs a third more memory than the JSON for the base64, and makes no network
// request of any kind — which matters, because SECURITY.md promises there are
// none and the manifest's `connect-src 'none'` enforces it.

/** The one subfolder of the browser's download directory Recall writes to. */
export const BACKUP_FOLDER = "Recall backups";

/** How many of its own files the scheduled export keeps. */
export const BACKUP_KEEP = 5;

export const AUTO_BACKUP_ALARM = "auto-backup";

/** Daily. Chrome will fire it late, never early, and never while asleep. */
export const AUTO_BACKUP_PERIOD_MINUTES = 24 * 60;

/**
 * What one run writes, relative to the download directory.
 *
 * Dated rather than timestamped, to read the same way as the manual export's
 * name. Two runs on one day do not collide: the caller passes
 * `conflictAction: "uniquify"` and Chrome appends " (1)".
 */
export function backupFilename(now: Date): string {
  return `${BACKUP_FOLDER}/recall-backup-${now.toISOString().slice(0, 10)}.json`;
}

const OUR_NAME = /^recall-backup-\d{4}-\d{2}-\d{2}(?: \(\d+\))?\.json$/;

/**
 * Whether a path is a file this feature wrote.
 *
 * Deliberately strict about the folder, and that is the whole point of the
 * function. `chrome.downloads` reports an absolute local path, and a manual
 * export lands in the download directory under a name of exactly the same
 * shape — so a match on the file name alone would let the pruning below delete
 * backups the user exported by hand. The folder is what separates ours from
 * theirs, and both separators appear because Windows reports backslashes.
 */
export function isScheduledBackup(path: string): boolean {
  const parts = path.split(/[\\/]/);
  const name = parts.at(-1) ?? "";
  const folder = parts.at(-2) ?? "";
  return folder === BACKUP_FOLDER && OUR_NAME.test(name);
}

/** As much of `chrome.downloads.DownloadItem` as the pruning reads. */
export interface BackupDownload {
  id: number;
  filename: string;
  startTime?: string;
  state?: string;
  exists?: boolean;
}

/**
 * The ids of our own backups that are past the keep count, newest kept.
 *
 * Ordered by when the download started rather than by name, because two runs
 * on one day produce names that do not sort. An item with no `startTime` sorts
 * oldest: the field is always there in Chrome, and guessing "newest" for a
 * record we cannot date would put a file we know nothing about at the front of
 * the list we are protecting.
 *
 * Handed back oldest first, so that a prune interrupted half way through — the
 * worker is allowed to stop whenever Chrome decides — has still deleted only
 * the oldest files, rather than leaving a hole in the middle of the set.
 */
export function supersededBackups(items: BackupDownload[], keep = BACKUP_KEEP): number[] {
  const ours = items.filter(
    (item) =>
      isScheduledBackup(item.filename) &&
      // Not a cancelled or in-flight download, and not one whose file the user
      // has already removed: there is nothing to delete and erasing the record
      // would hide that a day's backup never landed.
      (item.state === undefined || item.state === "complete") &&
      item.exists !== false,
  );

  ours.sort((a, b) => Date.parse(b.startTime ?? "") - Date.parse(a.startTime ?? "") || b.id - a.id);

  // Never everything. `keep` comes from a constant today, and a zero reaching
  // here would delete the file the run has just written.
  return ours
    .slice(Math.max(1, keep))
    .map((item) => item.id)
    .reverse();
}

const CHUNK = 0x8000;

/**
 * The snapshot as a data URL a download can be pointed at.
 *
 * The encode is explicit because `btoa` takes bytes, not text: a single
 * accented character in a page title throws, and every library has one. So the
 * JSON goes through TextEncoder first and the base64 is built from its bytes.
 */
export function snapshotDataUrl(snapshot: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot, null, 2));

  let binary = "";
  for (let at = 0; at < bytes.length; at += CHUNK) {
    // In chunks because `fromCharCode(...bytes)` overflows the argument list
    // somewhere around a hundred thousand of them — which a library of any
    // size, with its screenshots, passes easily.
    binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  }

  return `data:application/json;base64,${btoa(binary)}`;
}
