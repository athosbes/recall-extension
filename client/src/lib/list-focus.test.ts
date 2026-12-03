import { describe, expect, it } from "vitest";
import { nextFocusIndex } from "./list-focus";

describe("walking a list with the arrow keys", () => {
  it("moves one card at a time", () => {
    expect(nextFocusIndex("ArrowDown", 0, 5)).toBe(1);
    expect(nextFocusIndex("ArrowUp", 3, 5)).toBe(2);
  });

  // No wrap-around, on purpose: there is a "Show more" button under the list,
  // and silently sending the focus back to the top is how someone loses their
  // place in a library of forty pages.
  it("stops at both ends rather than wrapping", () => {
    expect(nextFocusIndex("ArrowDown", 4, 5)).toBeNull();
    expect(nextFocusIndex("ArrowUp", 0, 5)).toBeNull();
  });

  it("jumps to either end", () => {
    expect(nextFocusIndex("Home", 3, 5)).toBe(0);
    expect(nextFocusIndex("End", 1, 5)).toBe(4);
  });

  // Claiming a key and then doing nothing with it still calls preventDefault
  // at the caller, which would swallow a press the browser had a use for.
  it("claims nothing when it is already there", () => {
    expect(nextFocusIndex("Home", 0, 5)).toBeNull();
    expect(nextFocusIndex("End", 4, 5)).toBeNull();
  });

  it("leaves every other key to the browser", () => {
    for (const key of ["Enter", " ", "Tab", "ArrowLeft", "ArrowRight", "a", "Escape", "PageDown"]) {
      expect(nextFocusIndex(key, 1, 5)).toBeNull();
    }
  });

  it("has nowhere to go in an empty list", () => {
    expect(nextFocusIndex("ArrowDown", -1, 0)).toBeNull();
  });

  it("moves nowhere in a list of one", () => {
    expect(nextFocusIndex("ArrowDown", 0, 1)).toBeNull();
    expect(nextFocusIndex("ArrowUp", 0, 1)).toBeNull();
  });
});
