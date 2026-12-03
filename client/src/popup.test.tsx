import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "sonner";
import { Popup } from "./popup";
import { resetToasts } from "@/test/toasts";
import { repository } from "@/lib/memory";
import { CONFIRM_BEFORE_SAVE } from "@/lib/settings";
import { PENDING_SCREENSHOT_KEY, type PendingScreenshot } from "@/lib/pending-screenshot";
import { installChrome, uninstallChrome, type FakeChrome } from "@/test/chrome";
import { makeResource } from "@/test/resources";

// See client/src/test/toasts.tsx: sonner's queue is module state that outlives a
// test's DOM, which makes every `findByText` on a message a chance to match the
// previous case's.
vi.mock("sonner", () => import("@/test/toasts"));

const PAGE = "https://playwright.dev/docs/intro";
const CROP = "data:image/png;base64,iVBORw0KGgo=";

let chrome: FakeChrome;

/**
 * Stands in for `window.close`, which both save paths call.
 *
 * Mocked for the whole file and never restored, because jsdom's `close` really
 * does tear the window down — and it is called on a timer that outlives the
 * case that started it. Restoring the spy between cases let one of those timers
 * fire for real, and every test after it failed somewhere in React's unmount
 * with `document` undefined.
 */
const closed = vi.fn();

/**
 * Mounts the popup the way the extension does: the Toaster as a sibling and not
 * a child.
 *
 * That is load-bearing rather than tidy. Inside, it mounted only once the
 * capture form rendered — so the one message that fires before then, "a
 * screenshot from <domain> is waiting", was published to a Toaster that did not
 * exist yet and was never seen by anyone.
 */
function openPopup() {
  render(
    <>
      <Toaster position="top-center" />
      <Popup />
    </>,
  );
}

async function emptyLibrary() {
  for (const resource of await repository.listResources()) await repository.deleteResource(resource.id);
  for (const collection of await repository.listCollections()) {
    await repository.deleteCollection(collection.id);
  }
}

beforeAll(() => void vi.spyOn(window, "close").mockImplementation(closed));

beforeEach(() => {
  closed.mockClear();
  resetToasts();
});

afterEach(async () => {
  await emptyLibrary();
});

// At the end rather than between cases. A popup that was still finishing its
// `initialise` when its case ended would otherwise find the global gone and
// fail the *next* case, which is a long way from where the problem is.
afterAll(uninstallChrome);

describe("the popup on a page that is already saved", () => {
  beforeEach(async () => {
    chrome = installChrome({ tabs: [{ id: 1, url: PAGE, title: "Playwright", active: true }] });
    await repository.putResource(
      makeResource({ name: "Playwright", url: PAGE, domain: "playwright.dev", savedDaysAgo: 3 }),
    );
  });

  it("opens in update mode rather than offering to save a duplicate", async () => {
    openPopup();

    expect(await screen.findByRole("heading", { name: "Already in Recall" })).toBeTruthy();
    expect(screen.getByText("You saved this page 3 days ago.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Update/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Save to Recall/ })).toBeNull();
  });

  it("loads the record's own fields into the form, not the page's", async () => {
    openPopup();

    const name = (await screen.findByLabelText("Name")) as HTMLInputElement;
    expect(name.value).toBe("Playwright");
    // The escape hatch for a page whose content genuinely changed.
    expect(screen.getByRole("button", { name: "Save as a separate entry instead" })).toBeTruthy();
  });

  /**
   * The branch that one-click saving must not take.
   *
   * With "Review before saving" off, the popup writes and closes without ever
   * drawing the form — but only for a page it has not seen. Taking that path on
   * an already-saved page would overwrite the record with the page's own words
   * and close before anyone could see it happen.
   */
  it("still shows the form when one-click saving is on", async () => {
    await chrome.storage.local.set({ [CONFIRM_BEFORE_SAVE]: false });
    openPopup();

    expect(await screen.findByRole("heading", { name: "Already in Recall" })).toBeTruthy();
    expect(screen.queryByText("Saved to Recall")).toBeNull();
    expect(closed).not.toHaveBeenCalled();
    expect(await repository.listResources()).toHaveLength(1);
  });

  it("updates the record it found instead of adding a second one", async () => {
    openPopup();
    const acting = userEvent.setup();

    const name = await screen.findByLabelText("Name");
    await acting.clear(name);
    await acting.type(name, "Playwright, the docs");
    await acting.click(screen.getByRole("button", { name: /Update/ }));

    await waitFor(async () => {
      const saved = await repository.listResources();
      expect(saved).toHaveLength(1);
      expect(saved[0].name).toBe("Playwright, the docs");
    });
  });

  // The count drives the backup reminder, and an update is not a new capture.
  it("does not count an update towards the backup reminder", async () => {
    openPopup();
    const acting = userEvent.setup();

    await acting.click(await screen.findByRole("button", { name: /Update/ }));

    await waitFor(() => expect(closed).toHaveBeenCalled());
    expect(chrome.local.capturesSinceBackup).toBeUndefined();
  });
});

describe("the popup on a page it has not seen", () => {
  beforeEach(() => {
    chrome = installChrome({ tabs: [{ id: 1, url: PAGE, title: "Playwright", active: true }] });
  });

  it("shows the capture form by default", async () => {
    openPopup();

    expect(await screen.findByRole("heading", { name: "Capture" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Save to Recall/ })).toBeTruthy();
    // On by default: a capture that writes without showing what it wrote is the
    // surprising behaviour, so it is the one you opt into.
    expect(await repository.listResources()).toEqual([]);
  });

  it("marks what the form saved as reviewed, because someone saw it", async () => {
    openPopup();
    const acting = userEvent.setup();

    await acting.click(await screen.findByRole("button", { name: /Save to Recall/ }));

    await waitFor(async () => {
      const [saved] = await repository.listResources();
      expect(saved?.reviewed).toBe(true);
    });
    expect(chrome.local.capturesSinceBackup).toBe(1);
  });

  // The field the retrieval story rests on, and the first version of the form
  // that asks for it. Stored as an array, typed as a line.
  it("stores the cue the form asked for", async () => {
    openPopup();
    const acting = userEvent.setup();

    await acting.type(
      await screen.findByLabelText("When would you want this back?"),
      "next time I set up a database",
    );
    await acting.click(screen.getByRole("button", { name: /Save to Recall/ }));

    await waitFor(async () => {
      const [saved] = await repository.listResources();
      expect(saved?.whenToRemember).toEqual(["next time I set up a database"]);
    });
  });

  it("stores no cue when the line is left empty, rather than an empty one", async () => {
    openPopup();

    await userEvent.setup().click(await screen.findByRole("button", { name: /Save to Recall/ }));

    await waitFor(async () => {
      const [saved] = await repository.listResources();
      expect(saved?.whenToRemember).toEqual([]);
    });
  });

  it("refuses to save without a name", async () => {
    openPopup();
    const acting = userEvent.setup();

    await acting.clear(await screen.findByLabelText("Name"));
    await acting.click(screen.getByRole("button", { name: /Save to Recall/ }));

    expect(await screen.findByText("Give this a name first.")).toBeTruthy();
    expect(await repository.listResources()).toEqual([]);
  });
});

describe("the popup's one-click save", () => {
  beforeEach(() => {
    chrome = installChrome({
      tabs: [{ id: 1, url: PAGE, title: "Playwright", active: true }],
      local: { [CONFIRM_BEFORE_SAVE]: false },
    });
  });

  /**
   * "Review before saving", turned off.
   *
   * This path is the reader that setting never had: it was written by a switch
   * in Settings and read by nothing, so turning it off changed no behaviour
   * whatsoever while promising one-click saving.
   */
  it("writes the page and says what it wrote", async () => {
    openPopup();

    expect(await screen.findByText("Saved to Recall")).toBeTruthy();
    // Writing to the library and closing in silence is the behaviour that makes
    // people distrust a capture tool, so the name it stored is on screen.
    expect(screen.getByText("Playwright")).toBeTruthy();
    expect(screen.queryByLabelText("Name")).toBeNull();

    const [saved] = await repository.listResources();
    expect(saved.url).toBe(PAGE);
    // Nobody saw the title, description or tags the page supplied before they
    // were stored, which is precisely what `reviewed` records.
    expect(saved.reviewed).toBe(false);
    expect(chrome.local.capturesSinceBackup).toBe(1);
  });

  it("closes itself afterwards", async () => {
    openPopup();
    await screen.findByText("Saved to Recall");

    await waitFor(() => expect(closed).toHaveBeenCalled(), { timeout: 3000 });
  });

  // A page Recall cannot key on cannot be deduplicated later, so it is not
  // written without a person looking at it.
  it("falls back to the form on a page with no address to key on", async () => {
    chrome.setTabs([{ id: 1, url: "chrome://extensions", title: "Extensions", active: true }]);
    openPopup();

    expect(await screen.findByRole("heading", { name: "Capture" })).toBeTruthy();
    expect(await repository.listResources()).toEqual([]);
  });

  // Falling through leaves the form on screen, which is where someone whose
  // save just failed wants to be.
  it("falls back to the form when the write fails", async () => {
    const failing = vi
      .spyOn(repository, "putPortableResource")
      .mockRejectedValueOnce(new Error("QuotaExceededError"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    openPopup();

    expect(await screen.findByRole("heading", { name: "Capture" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Save to Recall/ })).toBeTruthy();
    expect(closed).not.toHaveBeenCalled();

    failing.mockRestore();
    logged.mockRestore();
  });
});

describe("the popup collecting a pending screenshot", () => {
  function queue(overrides: Partial<PendingScreenshot> = {}): PendingScreenshot {
    return {
      dataUrl: CROP,
      tabId: 1,
      normalizedUrl: PAGE,
      domain: "playwright.dev",
      capturedAt: Date.now(),
      ...overrides,
    };
  }

  it("attaches a crop taken on this page and empties the queue", async () => {
    chrome = installChrome({
      tabs: [{ id: 1, url: PAGE, title: "Playwright", active: true }],
      session: { [PENDING_SCREENSHOT_KEY]: queue() },
    });
    openPopup();

    const image = (await screen.findByAltText("Captured area")) as HTMLImageElement;
    expect(image.src).toBe(CROP);
    expect(screen.getByText("Captured from playwright.dev")).toBeTruthy();
    // A crop that was attached is spent.
    expect(chrome.session[PENDING_SCREENSHOT_KEY]).toBeUndefined();
  });

  /**
   * The crop taken on a page you had already bookmarked.
   *
   * It was read after the already-saved branch returned, so it was never
   * consumed there and the next unrelated capture picked it up instead — a
   * screenshot of webmail or a bank filed under a bookmark it was never taken
   * on, and then exported in the next plaintext backup.
   */
  it("attaches a crop to a page that is already saved", async () => {
    chrome = installChrome({
      tabs: [{ id: 1, url: PAGE, title: "Playwright", active: true }],
      session: { [PENDING_SCREENSHOT_KEY]: queue() },
    });
    await repository.putResource(makeResource({ name: "Playwright", url: PAGE, domain: "playwright.dev" }));

    openPopup();

    expect(await screen.findByAltText("Captured area")).toBeTruthy();
    expect(chrome.session[PENDING_SCREENSHOT_KEY]).toBeUndefined();
  });

  // Dropping it in silence would be safe but baffling: the user took that
  // screenshot on purpose and is owed an account of where it went.
  it("leaves a crop meant for another page, and says where it is", async () => {
    chrome = installChrome({
      tabs: [{ id: 1, url: PAGE, title: "Playwright", active: true }],
      session: {
        [PENDING_SCREENSHOT_KEY]: queue({
          normalizedUrl: "https://mail.example.com/inbox",
          domain: "mail.example.com",
          tabId: 9,
        }),
      },
    });
    openPopup();

    expect(
      await screen.findByText("A screenshot from mail.example.com is waiting — open Recall on that page."),
    ).toBeTruthy();
    expect(screen.queryByAltText("Captured area")).toBeNull();
    // Still queued, so opening Recall on that page picks it up.
    expect(chrome.session[PENDING_SCREENSHOT_KEY]).toBeDefined();
  });

  it("drops anything in the queue that is not an image it could have produced", async () => {
    chrome = installChrome({
      tabs: [{ id: 1, url: PAGE, title: "Playwright", active: true }],
      session: { [PENDING_SCREENSHOT_KEY]: queue({ dataUrl: "https://evil.example/beacon.png" }) },
    });
    openPopup();

    await screen.findByRole("heading", { name: "Capture" });
    expect(screen.queryByAltText("Captured area")).toBeNull();
  });
});

// The search row is why the popup is more than a capture form: the claim is
// that you find a page by describing it, and before this the only way to do
// that was four steps away — the toolbar icon, the library link, a page load
// and a tab.
describe("searching the library from the popup", () => {
  const opened = vi.fn();

  beforeAll(() => {
    // Spied once for the whole block, like `close` above: the popup opens a
    // result in a tab, and jsdom's `window.open` is not implemented.
    vi.spyOn(window, "open").mockImplementation(opened as unknown as typeof window.open);
  });

  beforeEach(async () => {
    opened.mockClear();
    // An unsaved page, so the capture form is what the search has to replace.
    chrome = installChrome({
      tabs: [{ id: 1, url: "https://example.com/unsaved", title: "Something else", active: true }],
    });
    await repository.putResource(makeResource({ name: "Playwright", url: PAGE, domain: "playwright.dev" }));
    await repository.putResource(
      makeResource({
        name: "Postgres indexing",
        url: "https://pg.example/indexes",
        domain: "pg.example",
        notes: "partial indexes are the trick",
      }),
    );
  });

  const search = async (query: string) => {
    openPopup();
    const box = await screen.findByLabelText("Search your library");
    await userEvent.type(box, query);
    return box;
  };

  it("shows what matches and stands down the capture form", async () => {
    await search("postgres");

    expect(await screen.findByText("Postgres indexing")).toBeTruthy();
    expect(screen.getByText(/pg\.example/)).toBeTruthy();
    // The page in front of you is not what you opened this for.
    expect(screen.queryByRole("button", { name: /Save to Recall/ })).toBeNull();
  });

  it("opens the best match on enter, and counts the visit against the words typed", async () => {
    await search("postgres");
    await screen.findByText("Postgres indexing");

    await userEvent.keyboard("{Enter}");

    await waitFor(() =>
      expect(opened).toHaveBeenCalledWith("https://pg.example/indexes", "_blank", "noopener,noreferrer"),
    );
    // What the history is for: not that a page was opened, but what you were
    // looking for when it answered.
    const history = await repository.listViewHistory();
    expect(history.map((entry) => [entry.resourceName, entry.query])).toEqual([
      ["Postgres indexing", "postgres"],
    ]);
  });

  it("gives the capture form back when the search is cleared", async () => {
    await search("postgres");
    await screen.findByText("Postgres indexing");

    await userEvent.click(screen.getByRole("button", { name: "Clear the search" }));

    expect(await screen.findByRole("button", { name: /Save to Recall/ })).toBeTruthy();
    expect(screen.queryByText("Postgres indexing")).toBeNull();
  });

  it("says so when nothing matches", async () => {
    await search("kubernetes");
    expect(await screen.findByText("Nothing in your library matches that.")).toBeTruthy();
  });

  it("refuses to open an entry that does not point at a web address", async () => {
    // Records are the user's own, but one can have arrived in a backup file,
    // and a "javascript:" URL opened from here would run in the tab.
    await repository.putResource(
      makeResource({ name: "Dangerous leftover", url: "javascript:alert(document.cookie)" }),
    );
    await search("dangerous");

    await userEvent.click(await screen.findByText("Dangerous leftover"));

    expect(await screen.findByText("That entry does not point at a web address.")).toBeTruthy();
    expect(opened).not.toHaveBeenCalled();
  });
});
