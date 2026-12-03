// The round trip, in a real browser with the packaged extension loaded.
//
// Everything here is something no unit test can reach, because the thing being
// checked is the browser's own answer: whether Chrome will run what packaging
// produced, whether the three contexts really do share one IndexedDB, whether a
// download and a re-upload survive the trip through the filesystem, and what
// Chrome will actually tell the service worker. The Chrome double in
// client/src/test/chrome.ts answers for the extension; only Chrome answers for
// Chrome — and the last test in this file exists because the two did not agree.
//
// It is deliberately not where behaviour is covered in detail: that is what the
// unit suite is for, and it runs in a fraction of the time. This is the run that
// would fail if the extension did not load at all.
//
// What cannot be driven from here, and why: a capture needs the `activeTab`
// grant, which Chrome gives only when the user invokes the toolbar action.
// Playwright cannot click a browser toolbar, and an extension page opened in a
// tab is itself the active tab — so the popup's own capture path is out of
// reach, and records arrive here through the other door the product offers, a
// restored backup.

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "./extension";
import { FIXTURE_ORIGIN } from "../playwright.config";

const SHADOW_DOM = `${FIXTURE_ORIGIN}/shadow-dom`;
const POSTGRES = `${FIXTURE_ORIGIN}/postgres-rows`;

/** A backup in the format `exportSnapshot` writes, as a file on disk. */
async function backupFile() {
  const now = new Date().toISOString();
  const resource = (id: string, name: string, url: string, notes: string, tags: string[]) => ({
    id,
    name,
    type: "page",
    url,
    normalizedUrl: url,
    description: name,
    whenToRemember: [],
    concepts: [],
    tags,
    collectionIds: [],
    notes,
    reviewed: true,
    source: { title: name, url, domain: "127.0.0.1", savedAt: now },
    feedback: { useful: 0, veryUseful: 0, notUseful: 0 },
    createdAt: now,
    updatedAt: now,
    viewCount: 0,
  });

  const directory = await mkdtemp(path.join(tmpdir(), "recall-backup-"));
  const file = path.join(directory, "recall-backup.json");
  await writeFile(
    file,
    JSON.stringify({
      format: "recall.backup",
      version: 2,
      exportedAt: now,
      resources: [
        resource(
          "res_shadow",
          "Shadow DOM and how to pierce it",
          SHADOW_DOM,
          "The one with the querySelector explanation.",
          ["browser"],
        ),
        resource("res_rows", "Counting rows in Postgres", POSTGRES, "Why an exact count is a scan.", [
          "database",
        ]),
      ],
      collections: [],
      relationships: [],
      viewHistory: [],
    }),
    "utf8",
  );
  return file;
}

test("the extension loads and keeps the menu it registered on install", async ({ worker }) => {
  // If this fails nothing else in the file means anything: it is the assertion
  // that the packaging step produced something Chrome will run.
  const refused = await worker.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        // There is no API for reading the menu back, so this tries to register
        // the same ids again. Chrome refuses a duplicate, and the refusal is
        // the evidence: the items the worker created on install are there.
        const ids = ["recall-save-selection", "recall-save-page", "recall-save-link"];
        const duplicates: string[] = [];
        let pending = ids.length;
        for (const id of ids) {
          chrome.contextMenus.create({ id, title: id, contexts: ["page"] }, () => {
            if (chrome.runtime.lastError) duplicates.push(id);
            pending -= 1;
            if (!pending) resolve(duplicates);
          });
        }
      }),
  );

  expect(refused.sort()).toEqual(["recall-save-link", "recall-save-page", "recall-save-selection"]);
});

test("the popup renders on a page the browser will not let it read", async ({ context, extensionId }) => {
  const article = await context.newPage();
  await article.goto(SHADOW_DOM);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);

  // A smoke test of the popup bundle, and a record of the limitation above. The
  // active tab in this window is the popup itself, so what it offers to save is
  // its own page — which is the whole reason the capture path cannot be driven
  // from here, stated as an assertion rather than as a comment.
  await expect(popup.getByRole("heading", { name: "Capture" })).toBeVisible();
  await expect(popup.getByLabel("Name")).toHaveValue("Recall Capture");
  await expect(popup.getByLabel("Name")).not.toHaveValue(/Shadow DOM/);
});

test("a restored library can be browsed, searched, exported and restored again", async ({
  context,
  extensionId,
}) => {
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/index.html`);
  await expect(dashboard.getByRole("heading", { name: "Nothing saved yet" })).toBeVisible();

  // Scoped to the sidebar and exact, because the library's own "Search instead"
  // link is also a button that says Search.
  const nav = (label: string) => dashboard.locator("aside").getByRole("button", { name: label, exact: true });

  // --- in through the restore path -----------------------------------------

  await nav("Backup & data").click();
  // The input is hidden and clicked for you by the Restore button; the file
  // picker itself is the one part of this flow a test cannot drive.
  await dashboard.locator('input[type="file"]').setInputFiles(await backupFile());
  await expect(dashboard.getByText("Restored — 2 added, 0 updated.")).toBeVisible();

  await nav("Library").click();
  await expect(dashboard.getByRole("heading", { name: "2 pages kept" })).toBeVisible();

  // --- the filters, in the browser they were written for --------------------

  // Opening one of these under jsdom costs about a minute, which is why the
  // unit tests reach the same setter through the subject chips and leave the
  // dropdowns to this run. See client/src/pages/LibraryView.test.tsx.
  await dashboard.getByRole("combobox", { name: "Tag" }).click();
  await dashboard.getByRole("option", { name: "#database" }).click();
  await expect(dashboard.getByRole("article")).toHaveCount(1);
  await expect(dashboard.getByRole("heading", { name: "Counting rows in Postgres" })).toBeVisible();

  await dashboard.getByRole("combobox", { name: "Tag" }).click();
  await dashboard.getByRole("option", { name: "All tags" }).click();
  await expect(dashboard.getByRole("article")).toHaveCount(2);

  // --- finding one by describing it ----------------------------------------

  await nav("Search").click();
  await dashboard.getByPlaceholder("that tool for scraping a site…").fill("querySelector");
  await expect(dashboard.getByRole("heading", { name: "Shadow DOM and how to pierce it" })).toBeVisible();
  await expect(dashboard.getByRole("heading", { name: "Counting rows in Postgres" })).toBeHidden();

  // --- out and back in again -----------------------------------------------

  await nav("Backup & data").click();
  const [download] = await Promise.all([
    dashboard.waitForEvent("download"),
    dashboard.getByRole("button", { name: "Export full backup" }).click(),
  ]);
  const exported = await download.path();
  expect(exported).toBeTruthy();
  await expect(dashboard.getByText("Exported 2 resources")).toBeVisible();

  await nav("Library").click();
  await dashboard.getByRole("button", { name: "Delete" }).first().click();
  await expect(dashboard.getByRole("heading", { name: "1 page kept" })).toBeVisible();

  await nav("Backup & data").click();
  await dashboard.locator('input[type="file"]').setInputFiles(exported!);
  await expect(dashboard.getByText("Restored — 1 added, 0 updated.")).toBeVisible();

  await nav("Library").click();
  await expect(dashboard.getByRole("heading", { name: "2 pages kept" })).toBeVisible();
  // The notes came back, not just the row: a restore that loses what you wrote
  // is not a restore.
  await expect(dashboard.getByText("The one with the querySelector explanation.")).toBeVisible();
});

/**
 * The ✓ badge cannot appear, and this test is here to say so until it can.
 *
 * `refreshBadge` asks the library for `changeInfo.url ?? tab.url` — and Chrome
 * gives an extension a tab's URL only with the `tabs` permission, or for a tab
 * the user granted `activeTab` to by invoking the toolbar action, and only until
 * that tab navigates. The manifest asks for neither. So on a page saved in a
 * previous session the worker is handed a tab with no URL, looks nothing up, and
 * clears the badge — which is precisely the claim the README makes and the one
 * the badge exists for: "the toolbar icon shows a ✓ when you are on it".
 *
 * It is not quite invisible, which is why it survived: right after a capture the
 * `activeTab` grant from that click is still live, so the refresh that follows
 * the save does see the URL and does set the ✓. It is the next visit that has
 * none. Nothing in cab73a4 caused this and nothing there could have caught it —
 * that fix made the worker *ask* again at the right moment, and asking is not
 * the part that was broken.
 *
 * Fixing it is a permission decision rather than a patch, so it is not made
 * here: `tabs` would let Recall read the address of every tab, which is a real
 * cost for a product whose case is that it reads nothing. When somebody takes
 * that decision this test fails, and the badge assertions it is standing in for
 * are the ones to write in its place.
 */
test("records that the service worker is told nothing about any tab", async ({ context, worker }) => {
  const article = await context.newPage();
  await article.goto(SHADOW_DOM);
  await article.bringToFront();

  const seen = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return {
      hasTab: tab?.id !== undefined,
      url: tab?.url ?? null,
      title: tab?.title ?? null,
      badge: tab?.id === undefined ? null : await chrome.action.getBadgeText({ tabId: tab.id }),
    };
  });

  // The tab is there. Everything about it that the badge needs is not.
  expect(seen.hasTab).toBe(true);
  expect(seen.url).toBeNull();
  expect(seen.title).toBeNull();
  expect(seen.badge).toBe("");
});
