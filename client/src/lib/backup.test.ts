import { describe, expect, it } from "vitest";
import {
  BACKUP_FOLDER,
  BACKUP_KEEP,
  backupFilename,
  isScheduledBackup,
  snapshotDataUrl,
  supersededBackups,
  type BackupDownload,
} from "./backup";

const DOWNLOADS = "C:\\Users\\test\\Downloads";

/** One of our own files, as `downloads.search` would report it on Windows. */
function ours(id: number, name: string, overrides: Partial<BackupDownload> = {}): BackupDownload {
  return {
    id,
    filename: `${DOWNLOADS}\\${BACKUP_FOLDER}\\${name}`,
    startTime: new Date(2026, 0, id).toISOString(),
    state: "complete",
    exists: true,
    ...overrides,
  };
}

describe("the backup file's name", () => {
  it("is dated and lives in Recall's own folder", () => {
    expect(backupFilename(new Date("2026-12-03T08:41:00Z"))).toBe(
      "Recall backups/recall-backup-2026-12-03.json",
    );
  });

  it("recognises what it wrote, wherever the browser put the folder", () => {
    expect(isScheduledBackup(`${DOWNLOADS}\\${BACKUP_FOLDER}\\recall-backup-2026-12-03.json`)).toBe(true);
    expect(isScheduledBackup(`/home/test/Downloads/${BACKUP_FOLDER}/recall-backup-2026-12-03.json`)).toBe(
      true,
    );
  });

  // Chrome's answer to a name that is taken, so this is not a hypothetical
  // shape: it is what the second run on one day produces.
  it("recognises the copy Chrome renames when two run on one day", () => {
    expect(isScheduledBackup(`${DOWNLOADS}\\${BACKUP_FOLDER}\\recall-backup-2026-12-03 (1).json`)).toBe(true);
  });

  // The heart of it. A manual export has the same name and sits one directory
  // up, so a match on the file name alone would hand the user's own backups to
  // the pruning below.
  it("does not claim a backup the user exported by hand", () => {
    expect(isScheduledBackup(`${DOWNLOADS}\\recall-backup-2026-12-03.json`)).toBe(false);
  });

  it("does not claim another file sitting in the same folder", () => {
    expect(isScheduledBackup(`${DOWNLOADS}\\${BACKUP_FOLDER}\\notes.json`)).toBe(false);
    expect(isScheduledBackup(`${DOWNLOADS}\\${BACKUP_FOLDER}\\recall-backup-2026-12-03.json.exe`)).toBe(
      false,
    );
    expect(isScheduledBackup(`${DOWNLOADS}\\${BACKUP_FOLDER}\\recall-backup-everything.json`)).toBe(false);
  });
});

describe("which backups are superseded", () => {
  it("keeps the newest and names the rest", () => {
    const files = [
      ours(1, "recall-backup-2026-01-01.json"),
      ours(2, "recall-backup-2026-01-02.json"),
      ours(3, "recall-backup-2026-01-03.json"),
    ];

    expect(supersededBackups(files, 2)).toEqual([1]);
  });

  it("keeps five by default, which is what the switch promises", () => {
    const files = Array.from({ length: 8 }, (_, index) =>
      ours(index + 1, `recall-backup-2026-01-0${index + 1}.json`),
    );

    // Oldest first: an interrupted prune should have taken only the oldest.
    expect(supersededBackups(files)).toEqual([1, 2, 3]);
    expect(files.length - supersededBackups(files).length).toBe(BACKUP_KEEP);
  });

  it("orders by when the download started, not by name", () => {
    // Two runs on one day: the renamed copy is the newer file and the plain
    // name is the older one, which sorting by name would get backwards.
    const files = [
      ours(1, "recall-backup-2026-01-01.json", { startTime: "2026-01-01T09:00:00.000Z" }),
      ours(2, "recall-backup-2026-01-01 (1).json", { startTime: "2026-01-01T21:00:00.000Z" }),
    ];

    expect(supersededBackups(files, 1)).toEqual([1]);
  });

  it("never empties the folder, even when asked to keep nothing", () => {
    const files = [ours(1, "recall-backup-2026-01-01.json"), ours(2, "recall-backup-2026-01-02.json")];

    // A zero reaching here would delete the file the run has just written.
    expect(supersededBackups(files, 0)).toEqual([1]);
  });

  it("leaves everything that is not one of its own files alone", () => {
    const files: BackupDownload[] = [
      ours(1, "recall-backup-2026-01-01.json"),
      { id: 2, filename: `${DOWNLOADS}\\recall-backup-2026-01-02.json`, startTime: "2026-06-01T00:00:00Z" },
      { id: 3, filename: `${DOWNLOADS}\\tax-return.pdf`, startTime: "2026-06-02T00:00:00Z" },
      ours(4, "recall-backup-2026-01-04.json"),
    ];

    expect(supersededBackups(files, 1)).toEqual([1]);
  });

  // Nothing to delete, and erasing the record would hide that a day's backup
  // never landed.
  it("passes over a download that failed or whose file is already gone", () => {
    const files = [
      ours(1, "recall-backup-2026-01-01.json", { exists: false }),
      ours(2, "recall-backup-2026-01-02.json", { state: "interrupted" }),
      ours(3, "recall-backup-2026-01-03.json"),
      ours(4, "recall-backup-2026-01-04.json"),
    ];

    expect(supersededBackups(files, 1)).toEqual([3]);
  });

  it("finds nothing to do in an empty download history", () => {
    expect(supersededBackups([])).toEqual([]);
  });
});

describe("the bytes a download is pointed at", () => {
  function decode(dataUrl: string) {
    const base64 = dataUrl.replace(/^data:application\/json;base64,/, "");
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  it("carries the snapshot and nothing else", () => {
    const snapshot = { resources: [{ id: "res_1", name: "Postgres indexing" }], collections: [] };
    const url = snapshotDataUrl(snapshot);

    expect(url.startsWith("data:application/json;base64,")).toBe(true);
    expect(decode(url)).toEqual(snapshot);
  });

  // The reason the encode goes through TextEncoder instead of `btoa(json)`:
  // `btoa` takes bytes, and one accented character in a page title throws.
  it("survives a title that is not ASCII", () => {
    const snapshot = { resources: [{ name: "Como configurar índices — 日本語 🌱" }] };

    expect(decode(snapshotDataUrl(snapshot))).toEqual(snapshot);
  });

  // `String.fromCharCode(...bytes)` overflows the argument list well before
  // this, and a library with screenshots in it reaches this size easily.
  it("encodes a payload far past the spread limit", () => {
    const snapshot = { resources: [{ notes: "x".repeat(400_000) }] };

    expect(decode(snapshotDataUrl(snapshot))).toEqual(snapshot);
  });

  it("makes no request of any kind, which is what the manifest enforces", () => {
    const url = snapshotDataUrl({ resources: [] });

    expect(url).not.toMatch(/^https?:/);
    expect(url).not.toMatch(/^blob:/);
  });
});
