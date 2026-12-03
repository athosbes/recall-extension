// The scheme as React sees it: what was picked, what it resolves to, and how
// to change it.
//
// The decision itself lives in `lib/theme.ts`, which runs at module scope in
// both entry points so the class is on <html> before the first paint. This file
// is only the part a component needs: the current value, and a setter.
//
// What was here before was a switch with nothing behind it — `switchable` was
// false, so `toggleTheme` was undefined, and every colour in the app was a hex
// literal anyway. The only honest statement about dark mode was that it did not
// exist. It exists now because the palette moved into tokens (see index.css).

import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  applyTheme,
  readThemeChoice,
  resolveTheme,
  systemPrefersDark,
  writeThemeChoice,
  type ResolvedTheme,
  type ThemeChoice,
} from "@/lib/theme";

interface ThemeContextValue {
  /** What the user picked, "system" included. */
  choice: ThemeChoice;
  /** What that means right now, with the browser's preference resolved. */
  theme: ResolvedTheme;
  setChoice: (choice: ThemeChoice) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [choice, setChoiceState] = useState<ThemeChoice>(readThemeChoice);
  const [prefersDark, setPrefersDark] = useState(systemPrefersDark);

  // Follow the browser while the choice is "system", including a change made
  // with the page already open — which is what happens on a machine that
  // switches scheme at sunset with the dashboard left in a tab.
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!query) return;

    const update = (event: MediaQueryListEvent) => setPrefersDark(event.matches);
    setPrefersDark(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const theme = resolveTheme(choice, prefersDark);

  useEffect(() => {
    applyTheme(theme, document.documentElement);
  }, [theme]);

  const value = useMemo(
    () => ({
      choice,
      theme,
      setChoice: (next: ThemeChoice) => {
        setChoiceState(next);
        writeThemeChoice(next);
      },
    }),
    [choice, theme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("useTheme must be used within ThemeProvider");
  return context;
}
