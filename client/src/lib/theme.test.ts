import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyStoredTheme,
  applyTheme,
  readThemeChoice,
  resolveTheme,
  THEME_KEY,
  writeThemeChoice,
} from "./theme";

/** jsdom has no `matchMedia` at all, so every test states what the browser says. */
function browserSays(prefersDark: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("dark") && prefersDark,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.style.colorScheme = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolving the choice", () => {
  it("follows the browser when the choice is to follow it", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  // The reason "system" is a third value rather than a default for one of the
  // other two: a pinned choice has to win over the browser, in both directions.
  it("ignores the browser when the user picked a scheme", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe("the stored choice", () => {
  it("follows the browser until someone picks something", () => {
    expect(readThemeChoice()).toBe("system");
  });

  it("remembers what was picked", () => {
    writeThemeChoice("dark");
    expect(readThemeChoice()).toBe("dark");
  });

  // The value is in localStorage, where anything on this origin can write, and
  // a value this does not recognise must not leave the UI schemeless.
  it("falls back to following the browser for a value it does not know", () => {
    localStorage.setItem(THEME_KEY, "sepia");
    expect(readThemeChoice()).toBe("system");
  });

  it("survives storage being unavailable", () => {
    const blocked = () => {
      throw new Error("denied");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);

    expect(readThemeChoice()).toBe("system");
    expect(() => writeThemeChoice("dark")).not.toThrow();
    vi.restoreAllMocks();
  });
});

describe("applying a scheme", () => {
  // Both classes, always: the tokens give the dark palette to
  // `:root:not(.light)` under a media query, so a light choice on a dark
  // machine only wins by saying `light` out loud.
  it("says which scheme it is, not just when it is dark", () => {
    applyTheme("light", document.documentElement);
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    applyTheme("dark", document.documentElement);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.classList.contains("light")).toBe(false);
  });

  // So the caret, the scrollbars and the native controls follow the page.
  it("sets color-scheme as well as the class", () => {
    applyTheme("dark", document.documentElement);
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });

  it("reads the stored choice and applies it in one step", () => {
    browserSays(false);
    writeThemeChoice("dark");

    expect(applyStoredTheme()).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("opens in the browser's scheme when nothing was picked", () => {
    browserSays(true);
    expect(applyStoredTheme()).toBe("dark");
  });

  // Chrome gives an extension page `matchMedia`, but a test environment and a
  // service worker do not, and neither should end up without a scheme.
  it("treats a browser that cannot answer as light", () => {
    expect(applyStoredTheme()).toBe("light");
    expect(document.documentElement.classList.contains("light")).toBe(true);
  });
});
