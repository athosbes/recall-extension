import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "sonner";
import { SettingsView } from "./SettingsView";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { repository } from "@/lib/memory";
import { AUTO_BACKUP, CAPTURE_PAGE_TEXT, CONFIRM_BEFORE_SAVE } from "@/lib/settings";
import { BACKUP_FOLDER } from "@/lib/backup";
import { THEME_KEY } from "@/lib/theme";
import { installChrome, uninstallChrome, type FakeBookmarkNode, type FakeChrome } from "@/test/chrome";
import { makeResource } from "@/test/resources";
import { resetToasts } from "@/test/toasts";

// See client/src/test/toasts.tsx: sonner's queue is module state that outlives a
// test's DOM, and the messages this file asserts on are what the restore path
// exists to say.
vi.mock("sonner", () => import("@/test/toasts"));

let chrome: FakeChrome;

function openSettings(resources = [makeResource({ name: "Playwright" })]) {
  render(
    <ThemeProvider>
      <Toaster position="top-center" />
      <SettingsView resources={resources} />
    </ThemeProvider>,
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

// The import writes hundreds of records at once and the user will not read
// them, so what is tested here is the part they do see: that they were asked
// before anything was read, told what was found before anything was written,
// and that the permission did not stay granted afterwards.
describe("SettingsView's bookmark import", () => {
  /** The shape `getTree()` returns: one unnamed super-root over the containers. */
  const tree = (...roots: FakeBookmarkNode[]): FakeBookmarkNode[] => [{ children: roots }];

  const startImport = () =>
    userEvent.click(screen.getByRole("button", { name: /import browser bookmarks/i }));

  it("asks first, shows what it found, and imports when confirmed", async () => {
    chrome.setBookmarkTree(
      tree({
        title: "Bookmarks bar",
        children: [
          {
            title: "Rust",
            children: [
              { title: "Tokio", url: "https://tokio.rs/", dateAdded: Date.UTC(2020, 0, 2) },
              { title: "Serde", url: "https://serde.rs/" },
            ],
          },
          { title: "A bookmarklet", url: "javascript:void(0)" },
        ],
      }),
    );
    openSettings([]);
    await startImport();

    // Asked at the moment of use, and asked before the tree was read: the
    // double refuses `getTree` without the grant.
    expect(chrome.permissionRequests).toEqual([["bookmarks"]]);

    // Nothing is written yet — the panel reports, then the user decides.
    const confirm = await screen.findByRole("button", { name: /Import 2/ });
    expect(screen.getByText(/1 skipped/)).toBeTruthy();
    await expect(repository.listResources()).resolves.toHaveLength(0);

    await userEvent.click(confirm);

    expect(await screen.findByText("Imported 2 bookmarks into 1 new collection.")).toBeTruthy();
    const imported = await repository.listResources();
    expect(imported.map((entry) => entry.name).sort()).toEqual(["Serde", "Tokio"]);
    // The folder the user made is the collection; the container above it is not.
    const collections = await repository.listCollections();
    expect(collections.map((entry) => entry.name)).toEqual(["Rust"]);
    // Unreviewed, so a thousand page titles do not reshape the subject list.
    expect(imported.every((entry) => entry.reviewed === false)).toBe(true);

    // Handed back: Recall needed it for the seconds the read took.
    await waitFor(() => expect(chrome.grantedPermissions.has("bookmarks")).toBe(false));
  });

  it("reads nothing when the prompt is refused", async () => {
    chrome.answerPermissionRequest(false);
    chrome.setBookmarkTree(tree({ title: "Bookmarks bar", children: [{ url: "https://tokio.rs/" }] }));
    openSettings([]);
    await startImport();

    expect(
      await screen.findByText("Recall cannot read your bookmarks without that permission."),
    ).toBeTruthy();
    await expect(repository.listResources()).resolves.toHaveLength(0);
    // Not "could not read your bookmarks": refusing is an answer, not a fault.
    expect(screen.queryByText("Could not read your bookmarks.")).toBeNull();
  });

  it("says so when every bookmark is already saved", async () => {
    // Through the repository, so the stored key is normalized the way capture
    // writes it — which is what the import matches against.
    await repository.putResource(makeResource({ name: "Tokio", url: "https://tokio.rs/docs" }));
    chrome.setBookmarkTree(
      // Same page, reached the way a newsletter link would write it.
      tree({ title: "Bookmarks bar", children: [{ url: "https://www.tokio.rs/docs/?utm_source=x#top" }] }),
    );
    openSettings([]);
    await startImport();

    expect(await screen.findByText("Nothing new to import. All 1 are already in your library.")).toBeTruthy();
    await expect(repository.listResources()).resolves.toHaveLength(1);
    await waitFor(() => expect(chrome.grantedPermissions.has("bookmarks")).toBe(false));
  });

  it("writes nothing when the import is cancelled", async () => {
    chrome.setBookmarkTree(tree({ title: "Bookmarks bar", children: [{ url: "https://tokio.rs/" }] }));
    openSettings([]);
    await startImport();

    await userEvent.click(await screen.findByRole("button", { name: /^Cancel$/ }));

    await expect(repository.listResources()).resolves.toHaveLength(0);
    await waitFor(() => expect(chrome.grantedPermissions.has("bookmarks")).toBe(false));
    expect(screen.getByRole("button", { name: /import browser bookmarks/i })).toBeTruthy();
  });
});

// This switch writes an unencrypted copy of the whole library to disk, so what
// is tested is the asking: that the permission is requested before the setting
// is stored, that a refusal leaves the switch alone, and that turning it off
// hands the permission back. The export itself belongs to the worker and is
// tested there.
describe("SettingsView's automatic backup switch", () => {
  const autoBackup = () => screen.findByRole("switch", { name: /Export a backup every day/ });

  it("is off until somebody turns it on", async () => {
    openSettings();

    expect((await autoBackup()).getAttribute("aria-checked")).toBe("false");
    expect(chrome.local[AUTO_BACKUP]).toBeUndefined();
  });

  it("asks for permission to write files before storing the setting", async () => {
    openSettings();

    await userEvent.setup().click(await autoBackup());

    await waitFor(() => expect(chrome.local[AUTO_BACKUP]).toBe(true));
    expect(chrome.permissionRequests).toEqual([["downloads"]]);
    expect(chrome.grantedPermissions.has("downloads")).toBe(true);
  });

  it("leaves the switch off when the prompt is refused", async () => {
    chrome.answerPermissionRequest(false);
    openSettings();

    await userEvent.setup().click(await autoBackup());

    expect(await screen.findByText("Recall cannot write backup files without that permission.")).toBeTruthy();
    // Nothing stored, so the worker schedules nothing: a switch that said "on"
    // here would promise a file that could never be written.
    expect(chrome.local[AUTO_BACKUP]).toBeUndefined();
    expect((await autoBackup()).getAttribute("aria-checked")).toBe("false");
  });

  it("hands the permission back when it is turned off", async () => {
    chrome = installChrome({ local: { [AUTO_BACKUP]: true } });
    chrome.grantedPermissions.add("downloads");
    openSettings();

    await waitFor(async () => expect((await autoBackup()).getAttribute("aria-checked")).toBe("true"));
    await userEvent.setup().click(await autoBackup());

    await waitFor(() => expect(chrome.local[AUTO_BACKUP]).toBe(false));
    // Kept while it is on, because the export runs with nobody present —
    // unlike the bookmark import, which gives it back after one read.
    expect(chrome.grantedPermissions.has("downloads")).toBe(false);
  });

  it("says where the files go and that older ones are deleted", async () => {
    openSettings();

    // The one promise worth stating in the UI, because it is the one that
    // would be data loss if it were not true.
    expect(await screen.findByText(/never touches a backup you exported by hand/)).toBeTruthy();
    // The folder name is part of that sentence rather than its own element:
    // the string is one catalogue entry with the folder substituted into it,
    // and a message cannot carry markup.
    expect(await screen.findByText(new RegExp(BACKUP_FOLDER))).toBeTruthy();
  });
});

// The colour scheme, as a control rather than as a palette — `lib/theme.test.ts`
// covers resolving and applying it. What matters here is that the three choices
// are reachable, that picking one is written down, and that the window changes.
describe("SettingsView's colour scheme", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
  });

  const option = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLInputElement;

  it("offers following the browser as a choice of its own", () => {
    openSettings();

    // Not a switch: a two-state control has nowhere to put "follow my browser",
    // and once anyone had touched it there would be no way back to it.
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(option(/Follow my browser/).checked).toBe(true);
  });

  it("writes the choice down and applies it", async () => {
    openSettings();

    await userEvent.setup().click(option(/^Dark/));

    expect(option(/^Dark/).checked).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    // localStorage rather than the library: it is read before the first paint,
    // so it cannot be anything asynchronous — and it is not carried in a backup.
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
  });

  // The light choice has to say so out loud, because the tokens hand the dark
  // palette to anything that is not `.light` while the browser is in dark mode.
  it("marks a light choice on the document, not just the absence of dark", async () => {
    openSettings();

    await userEvent.setup().click(option(/^Light/));

    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("opens on the choice it was left on", () => {
    localStorage.setItem(THEME_KEY, "dark");
    openSettings();

    expect(option(/^Dark/).checked).toBe(true);
    expect(screen.getByText(/showing dark/)).toBeTruthy();
  });

  // Real radios sharing one name, which is what makes the group a single tab
  // stop with the arrows moving inside it. The arrow behaviour itself belongs
  // to the browser — this asserts the thing that switches it on, since
  // user-event's emulation of it does not run under jsdom.
  it("is one keyboard stop rather than three", () => {
    openSettings();

    const names = new Set(screen.getAllByRole("radio").map((input) => input.getAttribute("name")));
    expect(names.size).toBe(1);
    // And no tabindex of our own over the top of it.
    for (const input of screen.getAllByRole("radio")) {
      expect(input.getAttribute("tabindex")).toBeNull();
    }
  });
});

// The switch that decides whether a capture keeps the body of the page, and
// the one that takes back what earlier captures kept. What matters here is not
// the boolean — settings.test.ts has that — but that the sentence saying what
// the switch does is on screen beside it, and that forgetting takes two
// deliberate clicks and leaves the records alone.
describe("SettingsView's page-text switch", () => {
  const switchFor = () => screen.findByRole("switch", { name: /Store the text of the page/ });

  it("is off until somebody turns it on", async () => {
    openSettings();
    expect((await switchFor()).getAttribute("aria-checked")).toBe("false");
  });

  it("writes what the capture path reads", async () => {
    openSettings();
    await userEvent.setup().click(await switchFor());

    await waitFor(() => expect(chrome.local[CAPTURE_PAGE_TEXT]).toBe(true));
  });

  it("shows the stored value rather than the default", async () => {
    chrome = installChrome({ local: { [CAPTURE_PAGE_TEXT]: true } });
    openSettings();

    await waitFor(() =>
      expect(
        screen.getByRole("switch", { name: /Store the text of the page/ }).getAttribute("aria-checked"),
      ).toBe("true"),
    );
  });

  // The three things that are true and not obvious: it is the whole body, a
  // page behind a login is a page, and it travels in every export from then on.
  it("says what it stores next to the switch rather than in a tooltip", async () => {
    openSettings();
    await switchFor();

    // One paragraph holding all three, not three phrases found anywhere on
    // the page: "behind a login" is also in the backup warning above, and a
    // test that passed on that would not be testing this warning at all.
    const warning = screen.getByText(/body of the page/);
    expect(warning.textContent).toMatch(/behind a login/);
    expect(warning.textContent).toMatch(/every backup you export/);
  });

  it("offers nothing to forget when nothing has been stored", async () => {
    openSettings();
    await switchFor();

    expect(screen.queryByRole("button", { name: /Forget the text already saved/ })).toBeNull();
  });

  it("counts what is stored and forgets it on a second click", async () => {
    const resource = makeResource({ name: "Redis" });
    await repository.putPortableResource({ ...resource, pageText: "Pipelining batches commands." });

    openSettings([resource]);
    const user = userEvent.setup();

    expect(await screen.findByText(/1 page is carrying its text/)).toBeTruthy();

    // Two clicks, because deleting part of the library is not something a
    // single stray click should do — and the second one says it cannot be
    // undone before it is taken.
    await user.click(screen.getByRole("button", { name: /Forget the text already saved/ }));
    expect(screen.getByText(/cannot be undone/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Forget it now/ }));

    expect(await screen.findByText(/Forgot the text of 1 page/)).toBeTruthy();
    expect(await repository.countPageText()).toBe(0);
    // The records stay. Only the text goes.
    expect(await repository.listResources()).toHaveLength(1);
  });

  it("keeps the text when the second click is cancelled", async () => {
    const resource = makeResource({ name: "Redis" });
    await repository.putPortableResource({ ...resource, pageText: "Pipelining batches commands." });

    openSettings([resource]);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /Forget the text already saved/ }));
    await user.click(screen.getByRole("button", { name: /Cancel/ }));

    expect(await repository.countPageText()).toBe(1);
  });
});
