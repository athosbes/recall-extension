// Why nothing here opens one of the dropdowns.
//
// The five filters are a mixture of Radix `Select`s and the plain buttons on the
// subject chips, and every one of them goes through the same `setFilter`. Opening
// a Radix `Select` under jsdom costs about a minute: its popover positions itself
// with floating-ui, jsdom reports every rectangle as zero, and the placement
// logic thrashes against that until it settles. Four of those and this file
// outweighs the rest of the suite, which is the thing `pnpm test` must not
// become.
//
// So the rule the filters share is tested through the chips, which reach it
// without a popover, and the dropdowns are driven in the end-to-end run instead
// — in a real browser, where they cost nothing and are what a user actually
// clicks. If that trade ever stops holding, this is the comment to delete.

import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LibraryView } from "./LibraryView";
import { buildCorpus } from "@/lib/relatedness";
import { makeResource } from "@/test/resources";
import type { Collection, MemoryResource, ViewHistoryRecord } from "@/types/memory";

const PAGE_SIZE = 25;

function show(
  resources: MemoryResource[],
  collections: Collection[] = [],
  viewHistory: ViewHistoryRecord[] = [],
) {
  const handlers = {
    onOpen: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onToggleLink: vi.fn(),
    onSearch: vi.fn(),
  };
  render(
    <LibraryView
      resources={resources}
      collections={collections}
      corpus={buildCorpus(resources)}
      confirmedLinks={new Map()}
      screenshotIds={new Set()}
      viewHistory={viewHistory}
      loading={false}
      {...handlers}
    />,
  );
  return handlers;
}

const cards = () => screen.queryAllByRole("article");

/** The titles on screen, in the order they are shown. */
const cardTitles = () => cards().map((card) => within(card).getByRole("heading").textContent);

/** One of the subject chips, by the term it carries. */
const chip = (term: string) => screen.getByRole("button", { name: new RegExp(`^${term}`) });

/** 30 pages about alpha and 30 about beta, in one library of 60. */
const split = [
  ...Array.from({ length: 30 }, (_, index) =>
    makeResource({ id: `a${index}`, name: `Alpha ${index}`, tags: ["alpha"], savedDaysAgo: index }),
  ),
  ...Array.from({ length: 30 }, (_, index) =>
    makeResource({ id: `b${index}`, name: `Beta ${index}`, tags: ["beta"], savedDaysAgo: 30 + index }),
  ),
];

describe("LibraryView's subject filter", () => {
  it("offers the subjects running through the library, with their sizes", () => {
    show(split);

    expect(chip("alpha").textContent).toBe("alpha30");
    expect(chip("beta").textContent).toBe("beta30");
  });

  it("narrows the list to one subject", async () => {
    show(split);

    await userEvent.setup().click(chip("alpha"));

    expect(cardTitles().every((title) => title?.startsWith("Alpha"))).toBe(true);
    expect(screen.getByText("30 of 60")).toBeTruthy();
  });

  it("clears the filter when the same subject is pressed again", async () => {
    show(split);
    const acting = userEvent.setup();

    await acting.click(chip("alpha"));
    expect(screen.getByRole("button", { name: "Show 5 more" })).toBeTruthy();

    await acting.click(chip("alpha"));

    // Back to the whole library behind the page, not just the same 25 cards.
    expect(screen.getByRole("button", { name: "Show 25 more" })).toBeTruthy();
    expect(screen.queryByText(/ of 60$/)).toBeNull();
  });

  it("clears the filter from the clear button", async () => {
    show(split);
    const acting = userEvent.setup();

    await acting.click(chip("alpha"));
    await acting.click(screen.getByRole("button", { name: "clear" }));

    expect(screen.queryByText(/ of 60$/)).toBeNull();
  });

  // A subject is a word some of the library shares, not all of it: a term in
  // every record groups nothing, and `deriveTopics` leaves it out. So the chips
  // only ever narrow, which is why there is no "nothing matches" state to reach
  // from them.
  it("narrows to the pages that share a word, and no others", async () => {
    // Three different days, because the default sort is by date and a tie in
    // it leaves the order to whatever the filter happened to build.
    const library = [
      makeResource({ id: "a", name: "Shadow DOM in Playwright", savedDaysAgo: 1 }),
      makeResource({ id: "b", name: "Shadow DOM in Vitest", savedDaysAgo: 2 }),
      makeResource({ id: "c", name: "Postgres rows", savedDaysAgo: 3 }),
    ];
    show(library);

    await userEvent.setup().click(chip("shadow"));

    expect(cardTitles()).toEqual(["Shadow DOM in Playwright", "Shadow DOM in Vitest"]);
    expect(screen.getByText("2 of 3")).toBeTruthy();
  });
});

describe("LibraryView paging", () => {
  it("shows a page at a time and grows on request", async () => {
    show(split);
    expect(cards()).toHaveLength(PAGE_SIZE);

    await userEvent.setup().click(screen.getByRole("button", { name: "Show 25 more" }));

    expect(cards()).toHaveLength(2 * PAGE_SIZE);
  });

  it("offers only what is left on the last page", async () => {
    show(split);
    const acting = userEvent.setup();

    await acting.click(screen.getByRole("button", { name: "Show 25 more" }));
    expect(screen.getByRole("button", { name: "Show 10 more" })).toBeTruthy();

    await acting.click(screen.getByRole("button", { name: "Show 10 more" }));
    expect(cards()).toHaveLength(60);
    expect(screen.queryByRole("button", { name: /^Show \d+ more$/ })).toBeNull();
  });

  /**
   * The third of the four fixes in the review commit.
   *
   * "Show 25 more" a few times and then a subject used to keep the longer page
   * against a different, smaller set: the narrowed view correlated several times
   * as many cards as the full one it replaced, and the button underneath offered
   * to show more of a list that had already ended. The five filters are now one
   * object behind one setter that resets the page, which is what the next filter
   * somebody adds cannot forget to do.
   */
  it("resets the page when a filter changes", async () => {
    show(split);
    const acting = userEvent.setup();

    await acting.click(screen.getByRole("button", { name: "Show 25 more" }));
    expect(cards()).toHaveLength(50);

    await acting.click(chip("alpha"));

    expect(cards()).toHaveLength(PAGE_SIZE);
    // And the button is back, offering the rest of the narrowed set rather than
    // more of a list that has already ended.
    expect(screen.getByRole("button", { name: "Show 5 more" })).toBeTruthy();
  });

  it("resets the page when a filter is cleared, too", async () => {
    show(split);
    const acting = userEvent.setup();

    await acting.click(chip("alpha"));
    await acting.click(screen.getByRole("button", { name: "Show 5 more" }));
    expect(cards()).toHaveLength(30);

    await acting.click(screen.getByRole("button", { name: "clear" }));

    expect(cards()).toHaveLength(PAGE_SIZE);
  });
});

describe("LibraryView's cards", () => {
  const library = [makeResource({ id: "a", name: "Playwright", domain: "playwright.dev" })];

  it("counts what is kept, in the singular when there is one", () => {
    show(library);
    expect(screen.getByRole("heading", { name: "1 page kept" })).toBeTruthy();
  });

  it("hands each row action the resource it belongs to", async () => {
    const handlers = show(library);
    const acting = userEvent.setup();

    await acting.click(screen.getByRole("button", { name: "Open" }));
    await acting.click(screen.getByRole("button", { name: "Edit" }));
    await acting.click(screen.getByRole("button", { name: "Delete" }));

    expect(handlers.onOpen).toHaveBeenCalledWith(library[0]);
    expect(handlers.onEdit).toHaveBeenCalledWith(library[0]);
    expect(handlers.onDelete).toHaveBeenCalledWith(library[0]);
  });

  it("sends the reader to search when browsing is not it", async () => {
    const handlers = show(library);

    await userEvent.setup().click(screen.getByRole("button", { name: "Search instead" }));

    expect(handlers.onSearch).toHaveBeenCalledWith("");
  });
});

describe("LibraryView, with nothing to show", () => {
  it("explains how to save the first page instead of showing empty filters", () => {
    show([]);

    expect(screen.getByText("Nothing saved yet")).toBeTruthy();
    expect(cards()).toEqual([]);
    expect(screen.queryByRole("button", { name: /^Show / })).toBeNull();
  });

  it("shows a spinner rather than an empty library while loading", () => {
    render(
      <LibraryView
        resources={[]}
        collections={[]}
        corpus={buildCorpus([])}
        confirmedLinks={new Map()}
        screenshotIds={new Set()}
        viewHistory={[]}
        loading
        onOpen={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onToggleLink={vi.fn()}
        onSearch={vi.fn()}
      />,
    );

    expect(screen.queryByText("Nothing saved yet")).toBeNull();
  });

  it("invites a first collection rather than showing an empty row of them", () => {
    show([makeResource({ id: "a", name: "Playwright" })]);

    expect(screen.getByText("No collections yet. Create one to group related pages.")).toBeTruthy();
  });
});

// The view history has been written on every open since the first version and
// shown nowhere. What it can say that the library cannot: the words that found
// the page.
describe("LibraryView's recently opened row", () => {
  function opened(resourceId: string, query: string, minutesAgo = 1): ViewHistoryRecord {
    return {
      id: `view_${resourceId}_${minutesAgo}`,
      resourceId,
      resourceName: resourceId,
      resourceType: "page",
      query,
      viewedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    };
  }

  const recent = () => {
    const section = screen.queryByRole("region", { name: "Recently opened" });
    return section
      ? within(section)
          .getAllByRole("button")
          .map((button) => button.textContent)
      : [];
  };

  it("is absent until something has been opened", () => {
    show([makeResource({ id: "res_a", name: "Playwright" })]);
    expect(screen.queryByText("Recently opened")).toBeNull();
  });

  it("shows the words that found the page", () => {
    show([makeResource({ id: "res_a", name: "Playwright" })], [], [opened("res_a", "browser testing")]);
    expect(recent()).toEqual(["Playwrightfound by “browser testing”"]);
  });

  it("names one page once, however many times it was opened", () => {
    show(
      [makeResource({ id: "res_a", name: "Playwright" }), makeResource({ id: "res_b", name: "Vitest" })],
      [],
      [opened("res_a", "latest", 1), opened("res_a", "first", 9), opened("res_b", "", 5)],
    );

    const rows = recent();
    expect(rows).toHaveLength(2);
    // The newest open wins, so the query shown is the one that found it last.
    expect(rows[0]).toContain("found by “latest”");
    expect(rows[0]).not.toContain("first");
  });

  // Deleting a page does not delete the history rows that mention it, and a row
  // offering to open something that is gone is worse than a shorter list.
  it("leaves out a page that is no longer in the library", () => {
    show(
      [makeResource({ id: "res_a", name: "Playwright" })],
      [],
      [opened("res_gone", "deleted", 1), opened("res_a", "still here", 2)],
    );

    expect(recent()).toEqual(["Playwrightfound by “still here”"]);
  });

  it("opens the page it names", async () => {
    const handlers = show(
      [makeResource({ id: "res_a", name: "Playwright" })],
      [],
      [opened("res_a", "browser testing")],
    );

    // Scoped to the strip: the card below it now has a title button with the
    // same name, which is the point of that change — so an unscoped query here
    // would match two controls and could not say which one was clicked.
    const section = screen.getByRole("region", { name: "Recently opened" });
    await userEvent.setup().click(within(section).getByRole("button", { name: /^Playwright/ }));

    expect(handlers.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "res_a" }));
  });

  it("falls back to when it was opened for a page reached without a search", () => {
    show([makeResource({ id: "res_a", name: "Playwright" })], [], [opened("res_a", "")]);
    expect(recent()[0]).toContain("Playwright");
    expect(recent()[0]).not.toContain("found by");
  });
});

// Reaching the list without a mouse. `CardList.test.tsx` covers the key
// handling on its own; this is the same thing through the real list, where the
// titles come from ResourceCard and there are other controls between them.
describe("LibraryView from the keyboard", () => {
  const title = (name: string) =>
    screen.getByRole("button", { name: new RegExp(`^${name}$`) }) as HTMLButtonElement;

  it("gives every card's title a control that Enter opens", async () => {
    const handlers = show([makeResource({ id: "res_a", name: "Playwright" })]);

    const button = title("Playwright");
    // It was an `h3` with an onClick: no role, no tab stop, no key handler.
    expect(button.tagName).toBe("BUTTON");
    expect(button.closest("h3")).not.toBeNull();

    button.focus();
    await userEvent.setup().keyboard("{Enter}");

    expect(handlers.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "res_a" }));
  });

  it("walks from one card to the next with the arrow keys", async () => {
    show([
      makeResource({ id: "res_a", name: "Playwright" }),
      makeResource({ id: "res_b", name: "Vitest" }),
      makeResource({ id: "res_c", name: "Postgres" }),
    ]);

    const user = userEvent.setup();
    title("Playwright").focus();

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(title("Vitest"));

    await user.keyboard("{End}");
    expect(document.activeElement).toBe(title("Postgres"));
  });

  // The filters above the list are select menus and a text field, where the
  // arrows mean what the browser says they mean.
  it("leaves the arrow keys alone outside the list", async () => {
    show([makeResource({ id: "res_a", name: "Playwright" })]);

    const field = screen.getByPlaceholderText("New collection name…");
    field.focus();
    await userEvent.setup().keyboard("{ArrowDown}");

    expect(document.activeElement).toBe(field);
  });
});
