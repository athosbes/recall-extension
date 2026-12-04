import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Imported before any Chrome double exists, which is the point: the module's
// own registration guard sees no `chrome` and stands down, so each case below
// starts a worker against a double of its own.
import { register } from "@/background";
import { repository } from "@/lib/memory";
import { installChrome, sendRuntimeMessage, uninstallChrome, type FakeChrome } from "@/test/chrome";
import { PENDING_SCREENSHOT_KEY, type PendingScreenshot } from "@/lib/pending-screenshot";
import { MEMORY_CHANGED_MESSAGE } from "@/lib/events";
import { makeResource } from "@/test/resources";

let chrome: FakeChrome;
let detach: () => void;

/** Starts a worker: a fresh double, the listeners attached to it. */
function startWorker(options: Parameters<typeof installChrome>[0] = {}) {
  chrome = installChrome(options);
  detach = register();
  return chrome;
}

/**
 * Lets a handler's promise chain finish; none of them is awaitable from here.
 *
 * Several turns rather than one, because a capture is three storage round trips
 * deep — find, put, bump — and a single tick would assert against a library that
 * had not been written to yet. Counted in turns of the event loop and not in
 * milliseconds, so it does not become slower on a loaded machine or flaky on a
 * fast one.
 */
async function settle(turns = 12) {
  for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Empties the library between cases.
 *
 * `repository` is a module singleton that holds its open database, so handing
 * the suite a fresh `IDBFactory` the way the storage tests do would not reach it
 * — the worker would go on writing to the first one. Clearing through the
 * interface is the only reset the code under test can actually see.
 */
async function emptyLibrary() {
  for (const resource of await repository.listResources()) await repository.deleteResource(resource.id);
  for (const collection of await repository.listCollections()) {
    await repository.deleteCollection(collection.id);
  }
}

function onClickData(overrides: Partial<chrome.contextMenus.OnClickData>) {
  return {
    editable: false,
    pageUrl: "https://news.example.com/weekly",
    ...overrides,
  } as chrome.contextMenus.OnClickData;
}

afterEach(async () => {
  detach?.();
  // In-flight writes first: one that landed after its own case would otherwise
  // reappear in the next, which is the failure mode this ordering exists for.
  await settle();
  uninstallChrome();
  await emptyLibrary();
});

describe("install", () => {
  beforeEach(() => startWorker());

  it("registers one menu item per thing you can right-click", async () => {
    chrome.runtime.onInstalled.emit();
    await settle();

    expect(chrome.menuItems.map((item) => [item.id, item.contexts])).toEqual([
      ["recall-save-selection", ["selection"]],
      ["recall-save-page", ["page"]],
      ["recall-save-link", ["link"]],
      ["recall-search-selection", ["selection"]],
    ]);
  });

  // The page and the link items were one entry registered for both contexts,
  // which is how the handler came to read the wrong URL. Separate ids are what
  // makes it possible for the handler to tell them apart at all, so the shape
  // is worth pinning and not only the behaviour.
  it("gives the link its own item rather than reusing the page's", async () => {
    chrome.runtime.onInstalled.emit();
    await settle();

    const link = chrome.menuItems.find((item) => item.contexts.includes("link"));
    const page = chrome.menuItems.find((item) => item.contexts.includes("page"));
    expect(link?.id).not.toBe(page?.id);
    expect(link?.title).toBe("Save this link to Recall");
  });

  it("schedules the backup check and colours the badge", async () => {
    chrome.runtime.onInstalled.emit();
    await settle();

    expect(chrome.alarmLog).toEqual([{ name: "backup-check", periodInMinutes: 720 }]);
    expect(chrome.badgeColor).toBe("#597c62");
  });
});

describe("the context menu's link item", () => {
  const LINK = "https://docs.example.com/guide";
  const PAGE = "https://news.example.com/weekly";

  beforeEach(() => {
    startWorker({ tabs: [{ id: 1, url: PAGE, title: "This week", active: true }] });
  });

  /**
   * The regression this whole file was written for.
   *
   * "Save this link to Recall" saved the page the link was sitting on, and the
   * only way to find out was to go looking for the link months later and get
   * the article it was mentioned in. Nothing about the old code looked wrong at
   * the call site — it read `tab.url`, which is correct for the other two items
   * — so the test has to assert on the URL that was stored, not on which field
   * the handler read.
   */
  it("saves the link, not the page it was found on", async () => {
    chrome.contextMenus.onClicked.emit(
      onClickData({ menuItemId: "recall-save-link", linkUrl: LINK, pageUrl: PAGE }),
      await chrome.tabs.get(1),
    );
    await settle();

    const saved = await repository.listResources();
    expect(saved.map((resource) => resource.url)).toEqual([LINK]);
    expect(await repository.findByUrl(PAGE)).toBeUndefined();
  });

  // Chrome hands an extension the href and no anchor text, so where the link
  // was found is the only context the record has to offer.
  it("records which site the link was found on", async () => {
    chrome.contextMenus.onClicked.emit(
      onClickData({ menuItemId: "recall-save-link", linkUrl: LINK, pageUrl: PAGE }),
      await chrome.tabs.get(1),
    );
    await settle();

    const [saved] = await repository.listResources();
    expect(saved.notes).toBe("Link found on news.example.com");
    // Nobody saw this record before it was written, and the title is a bare
    // address, so it must not lend its words to the subject corpus yet.
    expect(saved.reviewed).toBe(false);
  });

  // An href is written by the page. "javascript:" and application schemes reach
  // a handler if anything later opens them, and none of them is a page you
  // could return to anyway.
  it.each([
    ["javascript:alert(1)"],
    ["data:text/html,<script>alert(1)</script>"],
    ["file:///etc/passwd"],
    ["mailto:someone@example.com"],
    ["slack://channel?id=C1"],
  ])("refuses %s instead of storing it", async (href) => {
    chrome.contextMenus.onClicked.emit(
      onClickData({ menuItemId: "recall-save-link", linkUrl: href, pageUrl: PAGE }),
      await chrome.tabs.get(1),
    );
    await settle();

    expect(await repository.listResources()).toEqual([]);
    // Refused out loud. Dropping it in silence would read as a save that worked.
    expect(chrome.notificationLog.map((entry) => entry.id)).toEqual(["recall-link-refused"]);
  });

  // The href is in `info`, so this path does not need the tab at all — and a
  // menu click that arrives without one must still save the link.
  it("works when the browser hands over no tab", async () => {
    chrome.contextMenus.onClicked.emit(
      onClickData({ menuItemId: "recall-save-link", linkUrl: LINK, pageUrl: PAGE }),
      undefined,
    );
    await settle();

    expect((await repository.listResources()).map((resource) => resource.url)).toEqual([LINK]);
  });
});

describe("the context menu's other items", () => {
  const PAGE = "https://news.example.com/weekly";

  beforeEach(() => {
    startWorker({ tabs: [{ id: 1, url: PAGE, title: "This week", active: true }] });
  });

  it("saves the page for the page item", async () => {
    chrome.contextMenus.onClicked.emit(
      onClickData({ menuItemId: "recall-save-page" }),
      await chrome.tabs.get(1),
    );
    await settle();

    const [saved] = await repository.listResources();
    expect(saved.url).toBe(PAGE);
    expect(saved.name).toBe("This week");
  });

  it("keeps the selection with the page it was selected on", async () => {
    chrome.contextMenus.onClicked.emit(
      onClickData({ menuItemId: "recall-save-selection", selectionText: "the paragraph that mattered" }),
      await chrome.tabs.get(1),
    );
    await settle();

    const [saved] = await repository.listResources();
    expect(saved.notes).toBe('Selected text: "the paragraph that mattered"');
  });

  // Saving the same page twice is an append, not a second record — and the cap
  // applies to the result, because this path can be taken repeatedly.
  it("appends a second selection to the record already there", async () => {
    const tab = await chrome.tabs.get(1);
    chrome.contextMenus.onClicked.emit(
      onClickData({ menuItemId: "recall-save-selection", selectionText: "first" }),
      tab,
    );
    await settle();
    chrome.contextMenus.onClicked.emit(
      onClickData({ menuItemId: "recall-save-selection", selectionText: "second" }),
      tab,
    );
    await settle();

    const saved = await repository.listResources();
    expect(saved).toHaveLength(1);
    expect(saved[0].notes).toBe('Selected text: "first"\n\nSelected text: "second"');
  });

  it("opens the library with the selection as a query", async () => {
    chrome.contextMenus.onClicked.emit(
      onClickData({ menuItemId: "recall-search-selection", selectionText: "shadow dom" }),
      await chrome.tabs.get(1),
    );
    await settle();

    expect(chrome.openedTabs).toEqual([
      "chrome-extension://recalltestextensionidaaaaaaaaaaaa/index.html?q=shadow%20dom",
    ]);
    expect(await repository.listResources()).toEqual([]);
  });

  it("counts a new capture towards the backup reminder", async () => {
    chrome.contextMenus.onClicked.emit(
      onClickData({ menuItemId: "recall-save-page" }),
      await chrome.tabs.get(1),
    );
    await settle();

    expect(chrome.local.capturesSinceBackup).toBe(1);
  });
});

describe("the already-saved badge", () => {
  const SAVED = "https://playwright.dev/docs/intro";

  async function seed(url: string, name: string) {
    await repository.putResource(makeResource({ id: `res_${name}`, name, url }));
    // Seeding is itself a write, and a write in this context refreshes the
    // badge through `onMemoryChanged` — which is correct, and would make every
    // assertion below pass without the event it means to test. So the badge
    // starts each case blank, whatever the seeding did on the way in.
    await settle();
    chrome.badgeText.clear();
    chrome.badgeTitle.clear();
  }

  it("marks a tab whose page is in the library", async () => {
    startWorker({ tabs: [{ id: 4, url: SAVED, active: true }] });
    await seed(SAVED, "Playwright");

    chrome.tabs.onUpdated.emit(4, { status: "complete" }, { id: 4, url: SAVED, windowId: 1, active: true });
    await settle();

    expect(chrome.badgeText.get(4)).toBe("✓");
    expect(chrome.badgeTitle.get(4)).toBe("Already in Recall — Playwright");
  });

  // "" is Chrome's way of clearing a badge, and clearing it is as important as
  // setting it: the previous answer is per-tab and survives navigation.
  it("clears the badge on a page that is not", async () => {
    startWorker({ tabs: [{ id: 4, url: "https://example.com/unknown", active: true }] });

    chrome.tabs.onUpdated.emit(
      4,
      { url: "https://example.com/unknown" },
      { id: 4, url: "https://example.com/unknown", windowId: 1, active: true },
    );
    await settle();

    expect(chrome.badgeText.get(4)).toBe("");
    expect(chrome.badgeTitle.get(4)).toBe("Capture to Recall");
  });

  it("ignores an update that is neither a load nor a navigation", async () => {
    startWorker({ tabs: [{ id: 4, url: SAVED, active: true }] });

    chrome.tabs.onUpdated.emit(4, {}, { id: 4, url: SAVED, windowId: 1, active: true });
    await settle();

    expect(chrome.badgeText.has(4)).toBe(false);
  });

  it("re-reads the badge when a tab is brought to the front", async () => {
    startWorker({ tabs: [{ id: 4, url: SAVED, active: true }] });
    await seed(SAVED, "Playwright");

    chrome.tabs.onActivated.emit({ tabId: 4 });
    await settle();

    expect(chrome.badgeText.get(4)).toBe("✓");
  });

  it("survives a tab that closed between the lookup and the update", async () => {
    startWorker({ tabs: [] });

    chrome.tabs.onActivated.emit({ tabId: 404 });
    await settle();

    expect(chrome.badgeText.size).toBe(0);
  });

  /**
   * The second of the four fixes.
   *
   * A save in the popup travels over a BroadcastChannel, which only reaches
   * contexts that are already running — and MV3 unloads this worker after about
   * thirty seconds idle. So the ✓ stayed missing until the next navigation, at
   * the one moment the badge is worth reading. A runtime message starts the
   * worker, and this listener is what it starts it for.
   */
  it("re-reads every visible badge when another context says the library changed", async () => {
    startWorker({
      tabs: [
        { id: 4, url: SAVED, active: true },
        { id: 5, url: SAVED, active: false },
      ],
    });
    await seed(SAVED, "Playwright");

    await sendRuntimeMessage(chrome, { type: MEMORY_CHANGED_MESSAGE }, chrome.extensionPageSender());
    await settle();

    expect(chrome.badgeText.get(4)).toBe("✓");
    // Only the tabs the user can currently see; the background one is not read.
    expect(chrome.badgeText.has(5)).toBe(false);
  });

  it("ignores that message from anything that is not one of its own pages", async () => {
    startWorker({ tabs: [{ id: 4, url: SAVED, active: true }] });
    await seed(SAVED, "Playwright");

    // A content script runs with this extension's id; its URL is the page it
    // was injected into, which is the half that fails.
    await sendRuntimeMessage(chrome, { type: MEMORY_CHANGED_MESSAGE }, {
      id: "recalltestextensionidaaaaaaaaaaaa",
      url: "https://evil.example/post",
    } as chrome.runtime.MessageSender);
    await settle();

    expect(chrome.badgeText.has(4)).toBe(false);
  });
});

describe("area capture", () => {
  const PAGE = "https://mail.example.com/inbox";
  const CROP = "data:image/png;base64,iVBORw0KGgo=";

  /**
   * jsdom has neither `createImageBitmap` nor `OffscreenCanvas`, so the crop
   * itself is stubbed out. What is under test here is not the pixel arithmetic
   * but the envelope: which tab was photographed, and which page the crop is
   * then allowed to be attached to.
   */
  function stubCanvas() {
    const target = globalThis as unknown as Record<string, unknown>;
    target.createImageBitmap = async () => ({ width: 1200, height: 800, close() {} });
    target.OffscreenCanvas = class {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}
      getContext() {
        return { drawImage() {} };
      }
      async convertToBlob() {
        // jsdom's Blob has no `arrayBuffer`, and that is the only method the
        // crop reads off it on the way to base64.
        return {
          type: "image/png",
          arrayBuffer: async () => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer,
        } as unknown as Blob;
      }
    };
  }

  beforeEach(() => {
    stubCanvas();
    startWorker({ tabs: [{ id: 3, url: PAGE, title: "Inbox", windowId: 2, active: true }] });
    chrome.setVisibleTabImage(CROP);
  });

  function startCapture(sender = chrome.extensionPageSender()) {
    return sendRuntimeMessage(chrome, { type: "START_AREA_CAPTURE" }, sender);
  }

  /**
   * This listener injects a script into a tab and photographs it, which makes it
   * the amplifier that would turn any future scripting hole in the popup into
   * "screenshot any tab". Nothing can reach it today — there is no
   * `externally_connectable` — so the check is here for what the handler does,
   * not for a hole that exists.
   */
  it("refuses a request that did not come from one of its own pages", async () => {
    chrome.respondInTab(3, () => ({
      success: true,
      area: { x: 0, y: 0, width: 10, height: 10, devicePixelRatio: 1 },
    }));

    const response = await startCapture({
      id: "recalltestextensionidaaaaaaaaaaaa",
      url: "https://evil.example/post",
    } as chrome.runtime.MessageSender);

    expect(response).toEqual({ success: false, error: "Not allowed." });
    expect(chrome.session[PENDING_SCREENSHOT_KEY]).toBeUndefined();
  });

  it("leaves the crop for the page it was taken from", async () => {
    chrome.respondInTab(3, () => ({
      success: true,
      area: { x: 100, y: 50, width: 400, height: 300, devicePixelRatio: 2 },
    }));

    expect(await startCapture()).toEqual({ success: true });

    const pending = chrome.session[PENDING_SCREENSHOT_KEY] as PendingScreenshot;
    expect(pending.tabId).toBe(3);
    expect(pending.normalizedUrl).toBe(PAGE);
    expect(pending.domain).toBe("mail.example.com");
    expect(pending.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
  });

  // A tab that has never had the script injected answers nothing at all, which
  // is the only signal there is: `ensureContentScript` pings and reads the
  // rejection as "not there yet".
  it("injects the content script into a tab that has none yet", async () => {
    chrome.respondInTab(3, (message) => {
      if (message.type === "RECALL_PING") throw new Error("Receiving end does not exist.");
      return { success: true, area: { x: 0, y: 0, width: 10, height: 10, devicePixelRatio: 1 } };
    });

    expect(await startCapture()).toEqual({ success: true });
    expect(chrome.injectedScripts).toEqual([{ tabId: 3, files: ["content.js"] }]);
  });

  it("does not inject again into a tab that already answers", async () => {
    chrome.respondInTab(3, (message) =>
      message.type === "RECALL_PING"
        ? true
        : { success: true, area: { x: 0, y: 0, width: 10, height: 10, devicePixelRatio: 1 } },
    );

    expect(await startCapture()).toEqual({ success: true });
    expect(chrome.injectedScripts).toEqual([]);
  });

  it("passes a cancelled selection back rather than guessing an area", async () => {
    chrome.respondInTab(3, () => ({ success: false, error: "Cancelled" }));

    expect(await startCapture()).toEqual({ success: false, error: "Cancelled" });
    expect(chrome.session[PENDING_SCREENSHOT_KEY]).toBeUndefined();
  });

  // The drag lasts as long as the user takes, and `captureVisibleTab`
  // photographs whichever tab is in front now — so without the re-check this
  // produces a screenshot of a page the user never selected, cropped to
  // coordinates measured on a different one.
  it("refuses when the user switched tabs mid-selection", async () => {
    chrome.respondInTab(3, () => {
      chrome.setTabs([{ id: 7, url: "https://example.com/other", active: true }]);
      return { success: true, area: { x: 0, y: 0, width: 10, height: 10, devicePixelRatio: 1 } };
    });

    expect(await startCapture()).toEqual({
      success: false,
      error: "The tab changed before the screenshot was taken.",
    });
    expect(chrome.session[PENDING_SCREENSHOT_KEY]).toBeUndefined();
  });

  it("says nothing to capture when no tab is in front", async () => {
    chrome.setTabs([]);
    expect(await startCapture()).toEqual({ success: false, error: "No active tab to capture." });
  });

  // The popup closed the moment the user clicked the page, so the crop has to
  // be announced rather than dropped silently.
  it("reopens the popup to hand the crop over", async () => {
    chrome.respondInTab(3, () => ({
      success: true,
      area: { x: 0, y: 0, width: 10, height: 10, devicePixelRatio: 1 },
    }));

    await startCapture();
    expect(chrome.popupOpenCount).toBe(1);
    expect(chrome.notificationLog).toEqual([]);
  });

  it("falls back to a notification when Chrome refuses to open the popup", async () => {
    chrome.refusePopup(true);
    chrome.respondInTab(3, () => ({
      success: true,
      area: { x: 0, y: 0, width: 10, height: 10, devicePixelRatio: 1 },
    }));

    await startCapture();
    expect(chrome.notificationLog.map((entry) => entry.id)).toEqual(["recall-screenshot-ready"]);
  });
});

describe("the backup reminder", () => {
  const sevenDays = 7 * 24 * 60 * 60 * 1000;

  it("stays quiet when the last backup is recent and little has been saved", async () => {
    startWorker({ local: { lastBackupDate: Date.now() - 1000, capturesSinceBackup: 3 } });

    chrome.alarms.onAlarm.emit({ name: "backup-check" });
    await settle();

    expect(chrome.notificationLog).toEqual([]);
  });

  it("reminds after a week", async () => {
    startWorker({ local: { lastBackupDate: Date.now() - sevenDays - 1, capturesSinceBackup: 0 } });

    chrome.alarms.onAlarm.emit({ name: "backup-check" });
    await settle();

    expect(chrome.notificationLog).toHaveLength(1);
    expect(chrome.notificationLog[0].message).toContain("a week since your last backup");
    // A reminder worth acting on should wait rather than auto-dismiss, and a
    // reminder you cannot click is just nagging.
    expect(chrome.notificationLog[0].requireInteraction).toBe(true);
    expect(chrome.notificationLog[0].buttons).toEqual([{ title: "Open backup settings" }]);
  });

  describe("on a browser with no notification buttons", () => {
    // Firefox, in the one way it differs here that is not cosmetic. It
    // implements four notification fields — type, title, message, iconUrl — and
    // rejects `create` outright on a fifth rather than ignoring it, so a
    // `priority` sent there costs the whole notification. The double is given
    // that shape by taking away the event Firefox does not have, which is the
    // same thing `supportsRichNotifications` probes for.

    it("sends only the fields every engine implements", async () => {
      const fake = installChrome({ local: { lastBackupDate: Date.now() - sevenDays - 1 } });
      delete (fake.notifications as { onButtonClicked?: unknown }).onButtonClicked;
      chrome = fake;
      detach = register();

      chrome.alarms.onAlarm.emit({ name: "backup-check" });
      await settle();

      expect(chrome.notificationLog).toHaveLength(1);
      expect(Object.keys(chrome.notificationLog[0].options).sort()).toEqual([
        "iconUrl",
        "message",
        "title",
        "type",
      ]);
    });

    it("still registers, rather than throwing on a listener that is not there", async () => {
      // `notifications.onButtonClicked.addListener` on a browser without the
      // event is a TypeError during registration — which happens while the
      // worker is starting, so it would take every other listener with it.
      const fake = installChrome();
      delete (fake.notifications as { onButtonClicked?: unknown }).onButtonClicked;
      chrome = fake;

      expect(() => (detach = register())).not.toThrow();
      expect(chrome.notifications.onClicked.hasListeners()).toBe(true);

      // And the body of a notification is still clickable, which is the half of
      // the feature that survives.
      chrome.notifications.onClicked.emit("recall-backup-reminder");
      await settle();
      expect(chrome.notificationLog).toEqual([]);
    });
  });

  it("reminds after fifty captures, whatever the date says", async () => {
    startWorker({ local: { lastBackupDate: Date.now(), capturesSinceBackup: 50 } });

    chrome.alarms.onAlarm.emit({ name: "backup-check" });
    await settle();

    expect(chrome.notificationLog[0].message).toContain("50 pages saved");
  });

  /**
   * Pinned because it is a divergence, not a decision.
   *
   * `staleByDate` requires `lastBackupDate` to be a number, so a profile that
   * has never exported anything is never stale by date — while the settings
   * page reads the same absent value as "backup recommended" and says so. The
   * reminder only arrives there at fifty captures. Whichever way that is
   * settled, it should be settled with this test in front of whoever does it.
   */
  it("says nothing on a profile that has never backed up, unlike the settings page", async () => {
    startWorker({ local: { capturesSinceBackup: 1 } });

    chrome.alarms.onAlarm.emit({ name: "backup-check" });
    await settle();

    expect(chrome.notificationLog).toEqual([]);
  });

  it("ignores an alarm it did not set", async () => {
    startWorker({ local: { capturesSinceBackup: 500 } });

    chrome.alarms.onAlarm.emit({ name: "something-else" });
    await settle();

    expect(chrome.notificationLog).toEqual([]);
  });

  it("sends a click on the reminder to the settings tab", async () => {
    startWorker();

    chrome.notifications.onClicked.emit("recall-backup-reminder");
    await settle();

    expect(chrome.openedTabs).toEqual([
      "chrome-extension://recalltestextensionidaaaaaaaaaaaa/index.html?tab=settings",
    ]);
  });

  it("treats the notification's button the same as its body", async () => {
    startWorker();

    chrome.notifications.onButtonClicked.emit("recall-backup-reminder", 0);
    await settle();

    expect(chrome.openedTabs).toEqual([
      "chrome-extension://recalltestextensionidaaaaaaaaaaaa/index.html?tab=settings",
    ]);
  });

  it("sends a click on the screenshot notice to the popup", async () => {
    startWorker();

    chrome.notifications.onClicked.emit("recall-screenshot-ready");
    await settle();

    expect(chrome.popupOpenCount).toBe(1);
    expect(chrome.openedTabs).toEqual([]);
  });

  it("falls back to the library when the popup will not open", async () => {
    startWorker();
    chrome.refusePopup(true);

    chrome.notifications.onClicked.emit("recall-screenshot-ready");
    await settle();

    expect(chrome.openedTabs).toEqual(["chrome-extension://recalltestextensionidaaaaaaaaaaaa/index.html"]);
  });
});

describe("the address bar", () => {
  const SAVED = "https://playwright.dev/docs/intro";
  const DASHBOARD = "chrome-extension://recalltestextensionidaaaaaaaaaaaa/index.html";

  /** Types into the address bar and hands back what it was offered. */
  async function typed(text: string) {
    const offered: chrome.omnibox.SuggestResult[] = [];
    chrome.omnibox.onInputChanged.emit(text, (results) => void offered.push(...results));
    await settle();
    return offered;
  }

  async function seed(name: string, url: string) {
    await repository.putResource(
      makeResource({ id: `res_${name}`, name, url, domain: new URL(url).hostname }),
    );
  }

  /**
   * Starts a worker with the cached library and the last query dropped.
   *
   * Both are module state in the worker, and the module is imported once for
   * the whole file — so a case that does not clear them searches the library
   * the previous case left behind, and files its visit under the previous
   * case's words. A change to the library is the one thing that drops the
   * cache, which is why this goes through the message rather than a reset.
   */
  async function startAddressBar(options: Parameters<typeof startWorker>[0] = {}) {
    const fake = startWorker(options);
    await sendRuntimeMessage(fake, { type: MEMORY_CHANGED_MESSAGE }, fake.extensionPageSender());
    await typed("");
    await settle();
    return fake;
  }

  it("offers the saved pages that match what is being typed", async () => {
    await startAddressBar();
    await seed("Playwright", SAVED);
    await seed("Postgres", "https://www.postgresql.org/docs/current/queries.html");

    const offered = await typed("playwright");

    expect(offered.map((item) => item.content)).toEqual([SAVED]);
    expect(offered[0]?.description).toContain("<match>Playwright</match>");
  });

  // Chrome parses a description as XML, and this one is built out of words the
  // user typed, so the markup has to survive being quoted back at them.
  it("escapes the words it quotes back on the line above the suggestions", async () => {
    await startAddressBar();

    await typed("<img src=x>");

    expect(chrome.defaultSuggestion).toBe("Search your library for <match>&lt;img src=x&gt;</match>");
  });

  it("offers nothing at all until something has been typed", async () => {
    await startAddressBar();
    await seed("Playwright", SAVED);

    expect(await typed("   ")).toEqual([]);
    expect(chrome.defaultSuggestion).toBe("Search your library — describe the page you are looking for");
  });

  it("reads the library once for a word typed one letter at a time", async () => {
    await startAddressBar();
    await seed("Playwright", SAVED);
    const reads = vi.spyOn(repository, "listResources");

    await typed("p");
    await typed("pl");
    await typed("pla");

    expect(reads).toHaveBeenCalledTimes(1);
    reads.mockRestore();
  });

  it("reads it again once something has been saved while the bar is open", async () => {
    await startAddressBar();
    await seed("Playwright", SAVED);
    const reads = vi.spyOn(repository, "listResources");

    await typed("pl");
    await sendRuntimeMessage(chrome, { type: MEMORY_CHANGED_MESSAGE }, chrome.extensionPageSender());
    await settle();
    await typed("pla");

    expect(reads).toHaveBeenCalledTimes(2);
    reads.mockRestore();
  });

  it("offers nothing when the search fails, because there is nowhere to show an error", async () => {
    await startAddressBar();
    const failing = vi.spyOn(repository, "listResources").mockRejectedValueOnce(new Error("disk is gone"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await typed("playwright")).toEqual([]);
    expect(logged).toHaveBeenCalled();

    failing.mockRestore();
    logged.mockRestore();
  });

  it("opens the page a suggestion stands for in the tab it was typed in", async () => {
    await startAddressBar({ tabs: [{ id: 1, url: "about:blank", active: true }] });
    await seed("Playwright", SAVED);

    chrome.omnibox.onInputEntered.emit(SAVED, "currentTab");
    await settle();

    expect(chrome.navigatedTabs).toEqual([SAVED]);
    expect(chrome.openedTabs).toEqual([]);
  });

  it("opens a suggestion in a new tab when that is what was asked for", async () => {
    await startAddressBar({ tabs: [{ id: 1, url: "about:blank", active: true }] });
    await seed("Playwright", SAVED);

    chrome.omnibox.onInputEntered.emit(SAVED, "newBackgroundTab");
    await settle();

    expect(chrome.openedTabs).toEqual([SAVED]);
    expect(chrome.navigatedTabs).toEqual([]);
  });

  // Enter hands back the suggestion's address, not what was typed to find it —
  // and what was typed is the one thing the history is for.
  it("files the visit under the words that found the page", async () => {
    await startAddressBar({ tabs: [{ id: 1, url: "about:blank", active: true }] });
    // Its own record, because `listViewHistory` has no delete and so carries
    // every case in this file.
    await seed("Stylelint", "https://stylelint.io/user-guide/rules/");

    await typed("css linting");
    chrome.omnibox.onInputEntered.emit("https://stylelint.io/user-guide/rules/", "currentTab");
    await settle();

    const visits = (await repository.listViewHistory()).filter((row) => row.resourceId === "res_Stylelint");
    expect(visits.map((row) => row.query)).toEqual(["css linting"]);
  });

  it("searches the library when enter lands on the words rather than on a page", async () => {
    await startAddressBar({ tabs: [{ id: 1, url: "about:blank", active: true }] });

    chrome.omnibox.onInputEntered.emit("postgres rows", "currentTab");
    await settle();

    expect(chrome.openedTabs).toEqual([`${DASHBOARD}?q=postgres%20rows`]);
    expect(chrome.navigatedTabs).toEqual([]);
  });

  // A suggestion's address comes from a record, and a record can have come from
  // an imported file — so it is checked here like every other address in Recall.
  it("will not navigate to an address that is not http(s)", async () => {
    await startAddressBar({ tabs: [{ id: 1, url: "about:blank", active: true }] });

    chrome.omnibox.onInputEntered.emit("javascript:alert(document.cookie)", "currentTab");
    await settle();

    expect(chrome.navigatedTabs).toEqual([]);
    expect(chrome.openedTabs).toEqual([`${DASHBOARD}?q=javascript%3Aalert(document.cookie)`]);
  });
});

describe("the scheduled backup", () => {
  const ALARM = "auto-backup";

  /** What the download was actually pointed at, decoded back into a snapshot. */
  function writtenSnapshot(url: string) {
    const binary = atob(url.replace(/^data:application\/json;base64,/, ""));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  /** A worker whose profile has already granted the optional permission. */
  function startWithDownloads(options: Parameters<typeof startWorker>[0] = {}) {
    const fake = startWorker(options);
    fake.grantedPermissions.add("downloads");
    return fake;
  }

  // The plan's own done-when, in two halves: a file with no further
  // interaction, and a schedule for tomorrow.
  it("writes a file and schedules the next one as soon as it is turned on", async () => {
    startWithDownloads();
    await repository.putResource(makeResource({ name: "Postgres indexing" }));

    await chrome.storage.local.set({ autoBackup: true });
    await settle();

    expect(chrome.downloadedFiles).toHaveLength(1);
    expect(chrome.downloadedFiles[0].filename).toContain("Recall backups");
    expect(chrome.downloadedFiles[0].filename).toMatch(/recall-backup-\d{4}-\d{2}-\d{2}\.json$/);
    expect(chrome.scheduledAlarms.get(ALARM)?.periodInMinutes).toBe(24 * 60);
  });

  it("puts the library in the file, not a promise of one", async () => {
    startWithDownloads();
    await repository.putResource(makeResource({ name: "Postgres indexing" }));

    await chrome.storage.local.set({ autoBackup: true });
    await settle();

    const snapshot = writtenSnapshot(chrome.downloadedFiles[0].url);
    expect(snapshot.resources.map((resource: { name: string }) => resource.name)).toEqual([
      "Postgres indexing",
    ]);
  });

  // The other half of the done-when.
  it("leaves nothing scheduled when it is turned off", async () => {
    startWithDownloads({ local: { autoBackup: true } });
    chrome.runtime.onInstalled.emit();
    await settle();
    expect(chrome.scheduledAlarms.has(ALARM)).toBe(true);

    await chrome.storage.local.set({ autoBackup: false });
    await settle();

    expect(chrome.scheduledAlarms.has(ALARM)).toBe(false);
  });

  // Chrome drops an extension's alarms when it updates, so a schedule that is
  // only ever created by the switch is a schedule that stops at the next
  // release without anyone touching the switch.
  it("puts the schedule back after an update, because Chrome discards alarms", async () => {
    startWithDownloads({ local: { autoBackup: true } });

    chrome.runtime.onInstalled.emit();
    await settle();

    expect(chrome.scheduledAlarms.has(ALARM)).toBe(true);
  });

  it("schedules nothing on a profile that never turned it on", async () => {
    startWithDownloads();

    chrome.runtime.onInstalled.emit();
    await settle();

    expect(chrome.scheduledAlarms.has(ALARM)).toBe(false);
    expect(chrome.downloadedFiles).toEqual([]);
  });

  it("exports again when the daily alarm fires", async () => {
    startWithDownloads({ local: { autoBackup: true } });

    chrome.alarms.onAlarm.emit({ name: ALARM });
    await settle();

    expect(chrome.downloadedFiles).toHaveLength(1);
  });

  // An alarm can outlive the setting: it fires once more after the switch went
  // off, and a copy of the library on disk is not what "off" should produce.
  it("writes nothing when the alarm fires after it was turned off", async () => {
    startWithDownloads({ local: { autoBackup: false } });

    chrome.alarms.onAlarm.emit({ name: ALARM });
    await settle();

    expect(chrome.downloadedFiles).toEqual([]);
    expect(chrome.scheduledAlarms.has(ALARM)).toBe(false);
  });

  it("counts a scheduled file as a backup, so the reminder stops nagging", async () => {
    startWithDownloads({
      local: { autoBackup: true, lastBackupDate: Date.now() - 30 * 86_400_000, capturesSinceBackup: 70 },
    });

    chrome.alarms.onAlarm.emit({ name: ALARM });
    await settle();

    expect(chrome.local.capturesSinceBackup).toBe(0);
    expect(Date.now() - (chrome.local.lastBackupDate as number)).toBeLessThan(5000);

    // And the proof that it is the same two keys: the reminder, run straight
    // after, now has nothing to say.
    chrome.alarms.onAlarm.emit({ name: "backup-check" });
    await settle();
    expect(chrome.notificationLog).toEqual([]);
  });

  it("claims no backup when the download fails, and says so", async () => {
    startWithDownloads({ local: { autoBackup: true, capturesSinceBackup: 12 } });
    chrome.refuseDownloads(true);

    chrome.alarms.onAlarm.emit({ name: ALARM });
    await settle();

    expect(chrome.downloadedFiles).toEqual([]);
    // A failed write that resets the counter would silence the reminder about
    // a backup that does not exist.
    expect(chrome.local.capturesSinceBackup).toBe(12);
    expect(chrome.local.lastBackupDate).toBeUndefined();
    expect(chrome.notificationLog[0].message).toContain("could not write today's backup");
  });

  // `downloads` is optional and revocable from chrome://extensions, and this
  // runs with nobody there to ask. Failing quietly every day is the behaviour
  // to avoid.
  it("gives up and says so when the permission has been revoked", async () => {
    startWorker({ local: { autoBackup: true } });

    chrome.alarms.onAlarm.emit({ name: ALARM });
    await settle();

    expect(chrome.downloadedFiles).toEqual([]);
    expect(chrome.local.autoBackup).toBe(false);
    expect(chrome.scheduledAlarms.has(ALARM)).toBe(false);
    expect(chrome.notificationLog[0].title).toBe("Recall: automatic backups stopped");
    expect(chrome.notificationLog[0].buttons).toEqual([{ title: "Open backup settings" }]);
  });

  it("sends a click on that notice to the settings tab", async () => {
    startWorker({ local: { autoBackup: true } });
    chrome.alarms.onAlarm.emit({ name: ALARM });
    await settle();

    chrome.notifications.onClicked.emit("recall-auto-backup-stopped");
    await settle();

    expect(chrome.openedTabs).toEqual([
      "chrome-extension://recalltestextensionidaaaaaaaaaaaa/index.html?tab=settings",
    ]);
  });

  it("is not woken by every other thing written to storage", async () => {
    startWithDownloads({ local: { autoBackup: true } });

    await chrome.storage.local.set({ capturesSinceBackup: 4 });
    await settle();

    expect(chrome.downloadedFiles).toEqual([]);
  });

  describe("keeping the last five", () => {
    /** Five of its own files already on disk, oldest first. */
    function fiveOldBackups() {
      return chrome.setDownloads(
        [1, 2, 3, 4, 5].map((day) => ({
          id: day,
          filename: `Recall backups/recall-backup-2026-01-0${day}.json`,
          startTime: new Date(2026, 0, day).toISOString(),
        })),
      );
    }

    it("deletes the oldest once a sixth has landed", async () => {
      startWithDownloads({ local: { autoBackup: true } });
      fiveOldBackups();

      chrome.alarms.onAlarm.emit({ name: ALARM });
      await settle();

      expect(chrome.removedFiles).toEqual([1]);
      expect(chrome.downloadedFiles.map((item) => item.id)).not.toContain(1);
      expect(chrome.downloadedFiles).toHaveLength(5);
    });

    it("deletes nothing while there are five or fewer", async () => {
      startWithDownloads({ local: { autoBackup: true } });
      chrome.setDownloads([
        { id: 1, filename: "Recall backups/recall-backup-2026-01-01.json" },
        { id: 2, filename: "Recall backups/recall-backup-2026-01-02.json" },
      ]);

      chrome.alarms.onAlarm.emit({ name: ALARM });
      await settle();

      expect(chrome.removedFiles).toEqual([]);
      expect(chrome.downloadedFiles).toHaveLength(3);
    });

    // The one that would be data loss: a manual export carries the same name
    // one directory up, and six of them is a normal download history.
    it("never touches a backup the user exported by hand", async () => {
      startWithDownloads({ local: { autoBackup: true } });
      chrome.setDownloads(
        [1, 2, 3, 4, 5, 6].map((day) => ({
          id: day,
          filename: `recall-backup-2026-02-0${day}.json`,
          startTime: new Date(2026, 1, day).toISOString(),
        })),
      );

      chrome.alarms.onAlarm.emit({ name: ALARM });
      await settle();

      expect(chrome.removedFiles).toEqual([]);
      expect(chrome.downloadedFiles).toHaveLength(7);
    });

    it("carries on past a file the user has already deleted", async () => {
      startWithDownloads({ local: { autoBackup: true } });
      // Seven of its own, so two are past the keep count once today's lands —
      // and the older of those two is already gone from disk.
      chrome.setDownloads([
        {
          id: 90,
          filename: "Recall backups/recall-backup-2025-12-30.json",
          startTime: new Date(2025, 11, 30).toISOString(),
          exists: false,
        },
        {
          id: 91,
          filename: "Recall backups/recall-backup-2025-12-31.json",
          startTime: new Date(2025, 11, 31).toISOString(),
        },
        ...[1, 2, 3, 4, 5].map((day) => ({
          id: day,
          filename: `Recall backups/recall-backup-2026-01-0${day}.json`,
          startTime: new Date(2026, 0, day).toISOString(),
        })),
      ]);

      chrome.alarms.onAlarm.emit({ name: ALARM });
      await settle();

      // The missing one is left out rather than erased: nothing to delete, and
      // erasing the row would hide that a day's backup never landed.
      expect(chrome.removedFiles).toEqual([91, 1]);
      expect(chrome.downloadedFiles.some((item) => item.id === 90)).toBe(true);
    });
  });
});
