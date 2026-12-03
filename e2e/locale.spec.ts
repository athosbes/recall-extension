// The second language, in a real browser.
//
// Everything else about the catalogues is checked by unit tests: that they have
// the same keys, the same placeholders, nothing empty and nothing unused. None
// of that proves the one thing that matters — that Chrome finds the tree,
// matches the locale, and hands the extension Portuguese. Only a browser whose
// UI language is Portuguese can say that, and it took one to catch this working
// (the suite's other specs failed in Portuguese on a machine set to pt-BR,
// which is why they now pin `--lang`).
//
// This spec launches its own context rather than using the shared fixture,
// because the language is a launch switch: it cannot be changed afterwards.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import { PACKAGED_EXTENSION } from "./extension";

/** The same launch as the fixture's, with the UI language asked for. */
async function browserIn(language: string) {
  const profile = await mkdtemp(path.join(tmpdir(), "recall-locale-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: process.env.RECALL_E2E_CHANNEL ?? "chromium",
    headless: !process.env.RECALL_E2E_HEADED,
    args: [
      `--disable-extensions-except=${PACKAGED_EXTENSION}`,
      `--load-extension=${PACKAGED_EXTENSION}`,
      `--lang=${language}`,
    ],
  });

  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const extensionId = new URL(worker.url()).host;

  return { context, extensionId, profile };
}

async function close(context: BrowserContext, profile: string) {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}

test("the dashboard is in Portuguese on a browser that is", async () => {
  const { context, extensionId, profile } = await browserIn("pt-BR");

  try {
    const dashboard = await context.newPage();
    await dashboard.goto(`chrome-extension://${extensionId}/index.html`);

    // The sidebar, the heading and the empty state: one from a navigation list,
    // one with a count substituted into it, one long sentence.
    await expect(dashboard.getByRole("button", { name: "Biblioteca", exact: true })).toBeVisible();
    await expect(dashboard.getByRole("heading", { name: "0 páginas guardadas" })).toBeVisible();
    await expect(dashboard.getByRole("heading", { name: "Nada guardado ainda" })).toBeVisible();

    // And nothing English left over in the part of the page Recall draws.
    await expect(dashboard.getByText("Nothing saved yet")).toBeHidden();
  } finally {
    await close(context, profile);
  }
});

test("a language with no catalogue falls back to English", async () => {
  // Chrome has no Japanese catalogue to offer here, and `default_locale` in the
  // manifest is what stops that from rendering as a page of empty strings.
  const { context, extensionId, profile } = await browserIn("ja");

  try {
    const dashboard = await context.newPage();
    await dashboard.goto(`chrome-extension://${extensionId}/index.html`);

    await expect(dashboard.getByRole("heading", { name: "Nothing saved yet" })).toBeVisible();
  } finally {
    await close(context, profile);
  }
});
