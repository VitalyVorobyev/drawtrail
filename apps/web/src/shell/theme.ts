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
  if (!theme) return;
  document.documentElement.dataset["theme"] = theme;
  // The stylesheet may still be on its way this early.
  if (document.readyState === "complete") syncThemeColor();
  else window.addEventListener("load", syncThemeColor, { once: true });
}

/**
 * The colour the browser and the installed app paint around the page (status bar, title bar)
 * comes from `theme-color` in index.html, which follows the device's setting. A look chosen here
 * overrides the device, so the surround is set to the page's own background.
 */
function syncThemeColor(): void {
  const color = getComputedStyle(document.documentElement).backgroundColor;
  if (!color || color === "transparent" || color === "rgba(0, 0, 0, 0)") return;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.removeAttribute("media");
    meta.content = color;
  }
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
    syncThemeColor();
    setChosen(next);
  }, [theme]);

  return { theme, toggle };
}
