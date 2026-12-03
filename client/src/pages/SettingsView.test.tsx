import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "sonner";
import { SettingsView } from "./SettingsView";
import { repository } from "@/lib/memory";
import { CONFIRM_BEFORE_SAVE } from "@/lib/settings";
import { installChrome, uninstallChrome, type FakeChrome } from "@/test/chrome";
import { makeResource } from "@/test/resources";
import { resetToasts } from "@/test/toasts";

// See client/src/test/toasts.tsx: sonner's queue is module state that outlives a
// test's DOM, and the messages this file asserts on are what the restore path
// exists to say.
vi.mock("sonner", () => import("@/test/toasts"));

let chrome: FakeChrome;

function openSettings(resources = [makeResource({ name: "Playwright" })]) {
  render(
    <>
      <Toaster position="top-center" />
      <SettingsView resources={resources} />
    </>,
  );
}

const fileInput = () => document.querySelector('input[type="file"]') as HTMLInputElement;

/**
 * Hands the file input a backup.
 *
 * Directly, rather than through `userEvent.upload`: the input is `display:none`
 * and clicked for you by the Restore button, so there is no visible control to
 * drive — the browser's file picker is the part a test cannot have.
 */
function restore(contents: unknown) {
  const file = new File([JSON.stringify(contents)], "recall-backup.json", { type: "application/json" });
  const input = fileInput();
  Object.defineProperty(input, "files", { value: [file], configurable: true, writable: true });
  fireEvent.change(input);
}

/** A backup in the format `exportSnapshot` writes today. */
function snapshot(resources: unknown[]) {
  return {
    format: "recall.backup",
    version: 2,
    exportedAt: new Date().toISOString(),
    resources,
    collections: [],
    relationships: [],
    viewHistory: [],
  };
}

beforeEach(() => {
  chrome = installChrome();
  resetToasts();
});

afterEach(async () => {
  for (const resource of await repository.listResources()) await repository.deleteResource(resource.id);
});

afterAll(uninstallChrome);

describe("SettingsView's restore path", () => {
  it("reports what it added", async () => {
    openSettings();
    restore(snapshot([makeResource({ id: "res_new", name: "Vitest", domain: "vitest.dev" })]));

    expect(await screen.findByText("Restored — 1 added, 0 updated.")).toBeTruthy();
    expect((await repository.listResources()).map((entry) => entry.name)).toEqual(["Vitest"]);
  });

  /**
   * The count that does not add up is the point.
   *
   * Rows that fail validation used to be passed over in silence, which is what
   * made a tampered backup look like a clean restore — the only clue anyone
   * gets that the file contained something this version will not store is the
   * arithmetic not working out.
   */
  it("says how many rows it refused", async () => {
    openSettings();
    restore(
      snapshot([
        makeResource({ id: "res_good", name: "Vitest", domain: "vitest.dev" }),
        // What `migrateResource` actually refuses: a row that is not an object,
        // or one with no usable id. Everything else it fills in — a backup is
        // read as generously as it can be without inventing an identity.
        "not a record at all",
        { nothing: "useful" },
        null,
      ]),
    );

    expect(await screen.findByText("Restored — 1 added, 0 updated. 3 entries were skipped.")).toBeTruthy();
    expect(await repository.listResources()).toHaveLength(1);
  });

  it("gets the grammar right for a single refused row", async () => {
    openSettings();
    restore(snapshot([makeResource({ id: "res_good", name: "Vitest" }), { nothing: "useful" }]));

    expect(await screen.findByText("Restored — 1 added, 0 updated. 1 entry was skipped.")).toBeTruthy();
  });

  // Refusing to read a newer format is the honest failure: importing it would
  // mean dropping whatever that version added, and the merge keeps the later
  // `updatedAt`, so the half-understood copy would outrank the real one from
  // then on.
  it("refuses a backup from a newer version of Recall", async () => {
    openSettings();
    restore({ ...snapshot([makeResource({ id: "res_new", name: "Vitest" })]), version: 99 });

    expect(await screen.findByText("This backup was made by a newer version of Recall.")).toBeTruthy();
    expect(await repository.listResources()).toEqual([]);
  });

  // A file whose every resource row is refused is a different answer: there is
  // nothing to merge and nothing to count, so it is refused outright rather
  // than reported as a restore of zero.
  it("refuses a file in which no resource survives validation", async () => {
    openSettings();
    restore(snapshot([{ nothing: "useful" }, "not a record at all"]));

    expect(await screen.findByText("This backup contains no readable resources.")).toBeTruthy();
    expect(await repository.listResources()).toEqual([]);
  });

  // The "nothing new to restore" wording is the one that could swallow a count
  // whole, so it has to carry it too: a backup of pages you already have, plus
  // a row this version will not store.
  it("reports refusals even when nothing new was restored", async () => {
    const existing = makeResource({ id: "res_a", name: "Playwright", domain: "playwright.dev" });
    await repository.putResource(existing);
    openSettings([existing]);

    restore(snapshot([{ ...existing, updatedAt: new Date(0).toISOString() }, { nothing: "useful" }]));

    expect(
      await screen.findByText(
        "Nothing new to restore; your library is already up to date. 1 entry was skipped.",
      ),
    ).toBeTruthy();
  });

  it("says nothing about refusals when there were none", async () => {
    openSettings();
    restore(
      snapshot([
        makeResource({ id: "res_1", name: "Vitest" }),
        makeResource({ id: "res_2", name: "Playwright" }),
      ]),
    );

    const message = await screen.findByText("Restored — 2 added, 0 updated.");
    expect(message.textContent).not.toContain("skipped");
  });

  it("merges a page it already has rather than adding a second copy", async () => {
    const existing = makeResource({
      id: "res_a",
      name: "Playwright",
      domain: "playwright.dev",
      savedDaysAgo: 5,
    });
    await repository.putResource(existing);
    openSettings([existing]);

    // A different id, the same address, and something newer to say: matched on
    // the canonical URL, so a backup of a page you have since re-captured does
    // not leave you with two copies.
    restore(
      snapshot([
        { ...existing, id: "res_different", notes: "from the backup", updatedAt: new Date().toISOString() },
      ]),
    );

    expect(await screen.findByText("Restored — 0 added, 1 updated.")).toBeTruthy();
    const saved = await repository.listResources();
    expect(saved).toHaveLength(1);
    // A merge updates what a record says, never which page it points at — and
    // it keeps the identity the library already had.
    expect(saved[0].id).toBe("res_a");
    expect(saved[0].notes).toBe("from the backup");
  });

  // Otherwise a file could outrank everything in the library by claiming a date
  // that has not happened, and go on doing so at every later restore.
  it("does not let a backup outrank what is there by dating itself in the future", async () => {
    const existing = makeResource({ id: "res_a", name: "Playwright", domain: "playwright.dev" });
    await repository.putResource(existing);
    openSettings([existing]);

    restore(
      snapshot([
        {
          ...existing,
          notes: "from the backup",
          updatedAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
      ]),
    );

    expect(
      await screen.findByText("Nothing new to restore; your library is already up to date."),
    ).toBeTruthy();
    expect((await repository.listResources())[0].notes).toBe(existing.notes);
  });

  it("refuses a file that is not a backup, with the reason", async () => {
    openSettings();
    restore({ hello: "world" });

    expect(await screen.findByText("This file does not look like a Recall backup.")).toBeTruthy();
    expect(await repository.listResources()).toEqual([]);
  });

  it("clears the file input, so choosing the same file twice works", async () => {
    openSettings();
    restore(snapshot([makeResource({ id: "res_new", name: "Vitest" })]));

    await screen.findByText(/^Restored/);
    expect(fileInput().value).toBe("");
  });
});

describe("SettingsView's backup state", () => {
  it("recommends a backup on a library that has never had one", async () => {
    openSettings();

    expect(await screen.findByText("Backup recommended")).toBeTruthy();
    expect(screen.getByText(/last backup never/)).toBeTruthy();
  });

  it("stops recommending one right after an export", async () => {
    chrome = installChrome({ local: { lastBackupDate: Date.now(), capturesSinceBackup: 0 } });
    openSettings();

    await waitFor(() => expect(screen.queryByText("Backup recommended")).toBeNull());
  });

  it("recommends one again after fifty captures", async () => {
    chrome = installChrome({ local: { lastBackupDate: Date.now(), capturesSinceBackup: 50 } });
    openSettings();

    // The count, not the banner, is what this waits on. "Backup recommended" is
    // already on screen before the stored values arrive, because a library with
    // no backup date recommends one — so waiting for the banner would prove
    // nothing about the fifty captures.
    expect(await screen.findByText(/50 captured since/)).toBeTruthy();
    expect(screen.getByText("Backup recommended")).toBeTruthy();
  });

  it("records the export and resets the count", async () => {
    // jsdom has no download, and the anchor click is the whole of it.
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    chrome = installChrome({ local: { capturesSinceBackup: 7 } });
    await repository.putResource(makeResource({ id: "res_a", name: "Playwright" }));
    openSettings();

    await userEvent.setup().click(screen.getByRole("button", { name: /Export full backup/ }));

    expect(await screen.findByText("Exported 1 resources")).toBeTruthy();
    expect(chrome.local.capturesSinceBackup).toBe(0);
    expect(typeof chrome.local.lastBackupDate).toBe("number");
    vi.restoreAllMocks();
  });
});

describe("SettingsView's review-before-saving switch", () => {
  it("is on until somebody turns it off", async () => {
    openSettings();

    const toggle = await screen.findByRole("switch", { name: /Review before saving/ });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  // The switch that had no reader. Whatever it writes has to be the value the
  // popup reads, which is what makes the control mean anything at all.
  it("writes what the popup reads", async () => {
    openSettings();

    const toggle = await screen.findByRole("switch", { name: /Review before saving/ });
    await userEvent.setup().click(toggle);

    await waitFor(() => expect(chrome.local[CONFIRM_BEFORE_SAVE]).toBe(false));
  });

  it("shows the stored value rather than the default", async () => {
    chrome = installChrome({ local: { [CONFIRM_BEFORE_SAVE]: false } });
    openSettings();

    await waitFor(() =>
      expect(screen.getByRole("switch", { name: /Review before saving/ }).getAttribute("aria-checked")).toBe(
        "false",
      ),
    );
  });
});
