import { useCallback, useState, useSyncExternalStore } from "react";

import { THEME_KEY, readStored, writeStored } from "../lib/storage";

export type Theme = "light" | "dark";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function storedTheme(): Theme | null {
  const value = readStored(THEME_KEY);
  return value === "light" || value === "dark" ? value : null;
}

/** Applies the remembered look before the first paint. Without one, the device's setting decides (tokens.css). */
export function applyStoredTheme(): void {
  const theme = storedTheme();
  if (theme) document.documentElement.dataset["theme"] = theme;
}

function subscribeSystem(notify: () => void): () => void {
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

/** The look in effect and a switch for it. A choice is remembered on this device. */
export function useTheme(): { theme: Theme; toggle: () => void } {
  const [chosen, setChosen] = useState<Theme | null>(storedTheme);
  const systemDark = useSyncExternalStore(
    subscribeSystem,
    () => window.matchMedia(DARK_QUERY).matches,
    () => false,
  );
  const theme: Theme = chosen ?? (systemDark ? "dark" : "light");

  const toggle = useCallback(() => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset["theme"] = next;
    writeStored(THEME_KEY, next);
    setChosen(next);
  }, [theme]);

  return { theme, toggle };
}
