// The keyboard walking a list of cards, in a real DOM.
//
// `nextFocusIndex` has its own tests for the arithmetic; what cannot be checked
// there is the part that matters in use: which element ends up with the focus,
// and that the keys the rest of the page needs still reach it.

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CardList } from "./CardList";
import { CARD_TITLE_ATTRIBUTE } from "@/lib/list-focus";

/** A card as ResourceCard builds one: a title button and an action beside it. */
function card(name: string) {
  return (
    <article key={name}>
      <h3>
        <button type="button" {...{ [CARD_TITLE_ATTRIBUTE]: true }}>
          {name}
        </button>
      </h3>
      <button type="button">{`Delete ${name}`}</button>
    </article>
  );
}

function show(...names: string[]) {
  render(<CardList>{names.map(card)}</CardList>);
}

const title = (name: string) => screen.getByRole("button", { name });

describe("CardList", () => {
  it("moves the focus down and up the list", async () => {
    const user = userEvent.setup();
    show("Playwright", "Vitest", "Postgres");

    title("Playwright").focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(title("Vitest"));

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(title("Postgres"));

    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(title("Vitest"));
  });

  it("goes to the first and last card", async () => {
    const user = userEvent.setup();
    show("Playwright", "Vitest", "Postgres");

    title("Vitest").focus();
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(title("Postgres"));

    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(title("Playwright"));
  });

  it("stays put at the ends", async () => {
    const user = userEvent.setup();
    show("Playwright", "Vitest");

    title("Vitest").focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(title("Vitest"));
  });

  // Tab still walks into a card's own actions, and from there the arrows are
  // not ours — in a list the row actions are where Delete lives, and a key
  // press that moved the focus away from it would be its own bug.
  it("leaves the arrows alone when the focus is inside a card", async () => {
    const user = userEvent.setup();
    show("Playwright", "Vitest");

    const action = title("Delete Playwright");
    action.focus();
    await user.keyboard("{ArrowDown}");

    expect(document.activeElement).toBe(action);
  });

  it("does nothing when nothing in the list has the focus", async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="Search" />
        <CardList>{["Playwright", "Vitest"].map(card)}</CardList>
      </>,
    );

    const field = screen.getByLabelText("Search");
    field.focus();
    await user.keyboard("{ArrowDown}");

    // Which is what lets the arrows keep their meaning in the search box and in
    // every filter above the list.
    expect(document.activeElement).toBe(field);
  });

  it("opens a card from the keyboard", async () => {
    const user = userEvent.setup();
    const opened: string[] = [];
    render(
      <CardList>
        <article>
          <h3>
            <button
              type="button"
              {...{ [CARD_TITLE_ATTRIBUTE]: true }}
              onClick={() => opened.push("Playwright")}
            >
              Playwright
            </button>
          </h3>
        </article>
      </CardList>,
    );

    title("Playwright").focus();
    await user.keyboard("{Enter}");

    expect(opened).toEqual(["Playwright"]);
  });
});
