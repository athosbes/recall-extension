// Loading the packaged extension into a real browser profile.
//
// `launchPersistentContext` rather than a plain browser, because an extension
// needs a profile to be installed into — and a fresh one per test, because the
// library lives in that profile's IndexedDB and the badge is per-tab state that
// the service worker remembers. A shared profile would make the order of these
// tests part of what they assert.

import { mkdtemp, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test as base, chromium, type BrowserContext, type Worker } from "@playwright/test";

/** What `pnpm package:extension` writes, and what Chrome is pointed at. */
export const PACKAGED_EXTENSION = path.resolve(
  import.meta.dirname,
  "..",
  "dist",
  "recall-chromium-extension",
);

export interface ExtensionFixtures {
  context: BrowserContext;
  /** The MV3 service worker, for reading state only Chrome can answer for. */
  worker: Worker;
  extensionId: string;
}

export const test = base.extend<ExtensionFixtures>({
  // eslint-disable-next-line no-empty-pattern -- Playwright's fixture signature
  context: async ({}, use) => {
    try {
      await access(path.join(PACKAGED_EXTENSION, "manifest.json"));
    } catch {
      throw new Error(
        `No packaged extension at ${PACKAGED_EXTENSION}. Run "pnpm build && pnpm package:extension" first.`,
      );
    }

    const profile = await mkdtemp(path.join(tmpdir(), "recall-e2e-"));
    const context = await chromium.launchPersistentContext(profile, {
      // Extensions do not load in Chromium's old headless mode. The `chromium`
      // channel is the new one, where they do — so this runs headless on a CI
      // machine with no display, without `xvfb` in front of it.
      //
      // Overridable because Playwright's own Chromium does not start on every
      // Windows machine, and "it will not start" is a poor reason to be unable
      // to run this at all: RECALL_E2E_CHANNEL=chrome (or msedge) runs it
      // against a browser already installed. CI uses the default, which is the
      // one the extension is packaged for.
      //
      // That escape hatch is the second thing to try, not the first. A stable
      // Chrome release no longer honours `--load-extension`, so the browser
      // comes up with no extension in it and every test times out waiting for
      // the service worker. When the failure is "the side-by-side configuration
      // is incorrect", the browser is fine and its directory is not: install it
      // outside %LOCALAPPDATA% with PLAYWRIGHT_BROWSERS_PATH (see the README).
      channel: process.env.RECALL_E2E_CHANNEL ?? "chromium",
      // Headless unless asked otherwise. A stable Chrome or Edge release only
      // loads an unpacked extension with a window on screen, so a local run
      // against one of those needs RECALL_E2E_HEADED=1.
      headless: !process.env.RECALL_E2E_HEADED,
      args: [
        `--disable-extensions-except=${PACKAGED_EXTENSION}`,
        `--load-extension=${PACKAGED_EXTENSION}`,
        // The UI language, pinned, because `chrome.i18n` takes the catalogue
        // from it: on a machine whose browser is in Portuguese the extension
        // renders in Portuguese, and every assertion in these specs is written
        // in English. The alternative — asserting in whichever language the
        // developer's browser happens to be in — is not a test.
        //
        // `locale` in the context options is not this. That sets
        // `Accept-Language` and what JavaScript formats dates in; the browser's
        // own UI language, which is what an extension's strings follow, is this
        // switch.
        "--lang=en-US",
      ],
    });

    await use(context);

    await context.close();
    await rm(profile, { recursive: true, force: true });
  },

  worker: async ({ context }, use) => {
    // Chrome starts the worker to deliver `onInstalled`, so it is usually
    // already there; waiting covers the case where this test got in first.
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    await use(worker);
  },

  extensionId: async ({ worker }, use) => {
    await use(new URL(worker.url()).host);
  },
});

export { expect } from "@playwright/test";
