// Which colour scheme the UI is in: the decision, outside React.
//
// This is not in `ThemeContext` because the popup has no provider — it mounts
// its own tree with its own Toaster — and because the class has to be on
// `<html>` before the first paint. A React effect runs after it, so the popup
// would open white and turn dark a frame later, every single time. Module scope
// in both entry points is the only place early enough.
//
// localStorage, not `chrome.storage`: the popup and the dashboard are one
// origin, so they share it, and reading it is synchronous. `chrome.storage` is
// async, which is exactly the frame this is trying to avoid. The scheme is a
// per-device preference by nature, and losing it costs one click.

export type ThemeChoice = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_KEY = "recall.theme";
export const THEME_DEFAULT: ThemeChoice = "system";

/** The three in the order the control offers them. */
export const THEME_CHOICES: ThemeChoice[] = ["system", "light", "dark"];

function isChoice(value: unknown): value is ThemeChoice {
  return value === "system" || value === "light" || value === "dark";
}

/**
 * What the user picked, or "system" where nothing was picked or storage is
 * unreadable. Following the browser is the answer that needs nothing stored.
 */
export function readThemeChoice(): ThemeChoice {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return isChoice(stored) ? stored : THEME_DEFAULT;
  } catch {
    return THEME_DEFAULT;
  }
}

export function writeThemeChoice(choice: ThemeChoice): void {
  try {
    localStorage.setItem(THEME_KEY, choice);
  } catch {
    // The scheme still applies to this page; it just will not be remembered.
    // Worth less than throwing in the middle of a colour change.
  }
}

/** Whether the browser itself is in dark mode. False wherever nothing answers. */
export function systemPrefersDark(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches);
}

/**
 * "System" is a value of its own, not a third name for one of the other two: a
 * profile that follows the browser is not the same as one pinned to light, and
 * collapsing them would make "follow my system" unreachable the moment anyone
 * touched the control.
 */
export function resolveTheme(choice: ThemeChoice, prefersDark: boolean): ResolvedTheme {
  if (choice === "system") return prefersDark ? "dark" : "light";
  return choice;
}

/**
 * Writes the scheme where CSS can see it.
 *
 * Both classes are written, never just one. The tokens in `index.css` give the
 * dark palette to `:root:not(.light)` inside a `prefers-color-scheme` query —
 * which is what makes the pre-paint default right — so a light choice on a dark
 * machine has to say `light` out loud to win. `color-scheme` is set so the
 * caret, the scrollbars and the native form controls follow too.
 */
export function applyTheme(theme: ResolvedTheme, root: HTMLElement): void {
  root.classList.toggle("dark", theme === "dark");
  root.classList.toggle("light", theme === "light");
  root.style.colorScheme = theme;
}

/**
 * Reads the stored choice and applies it. Called at module scope by both
 * entry points, before anything renders.
 */
export function applyStoredTheme(): ResolvedTheme {
  const theme = resolveTheme(readThemeChoice(), systemPrefersDark());
  if (typeof document !== "undefined") applyTheme(theme, document.documentElement);
  return theme;
}
