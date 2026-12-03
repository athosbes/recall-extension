// Moving between cards with the arrow keys: the arithmetic, on its own.
//
// A library of forty pages is forty cards, each with four controls. Reaching
// the last one with Tab alone is around a hundred and sixty presses, which is
// the same as saying the list cannot be used from the keyboard. The arrows make
// each card one stop.
//
// No wrap-around. Down on the last card does nothing rather than jumping to the
// first: there is a "Show more" button below the list, and silently sending the
// focus back to the top is how a keyboard user loses their place entirely.

/** Marks the one control in a card that the arrow keys move between. */
export const CARD_TITLE_ATTRIBUTE = "data-card-title";

/**
 * Where a key press should send the focus, or null to leave it alone.
 *
 * `current` is the index of the card that has the focus now, `count` how many
 * are on screen. Keys this does not claim must keep their meaning — Tab still
 * walks into the card's own actions, and anything typed in a field above is
 * none of this function's business.
 */
export function nextFocusIndex(key: string, current: number, count: number): number | null {
  if (count === 0) return null;

  switch (key) {
    case "ArrowDown":
      return current < count - 1 ? current + 1 : null;
    case "ArrowUp":
      return current > 0 ? current - 1 : null;
    case "Home":
      return current === 0 ? null : 0;
    case "End":
      return current === count - 1 ? null : count - 1;
    default:
      return null;
  }
}
