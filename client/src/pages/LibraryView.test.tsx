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
import type { Collection, MemoryResource } from "@/types/memory";

const PAGE_SIZE = 25;

function show(resources: MemoryResource[], collections: Collection[] = []) {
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
