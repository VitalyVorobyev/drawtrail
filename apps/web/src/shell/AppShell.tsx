import { BookOpen, Frame, Moon, Palette, Plus, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { Link, Outlet, useLocation } from "react-router";

import { cn } from "../lib/cn";
import { t } from "../messages";
import type { MessageKey } from "../messages";
import { paths } from "../paths";
import { Avatar } from "../profile/Avatar";
import { useProfile } from "../profile/ProfileContext";
import { useImport } from "../studio/import/ImportContext";
import { Button, IconButton } from "../ui/Button";
import { useTheme } from "./theme";

interface Space {
  to: string;
  label: MessageKey;
  icon: ReactNode;
  /** Whether a location belongs to this space. */
  owns: (pathname: string) => boolean;
}

const SPACES: readonly Space[] = [
  {
    to: paths.studio,
    label: "nav.studio",
    icon: <Palette size={22} />,
    owns: (pathname) => pathname === "/" || pathname.startsWith("/works/"),
  },
  { to: paths.worlds, label: "nav.worlds", icon: <BookOpen size={22} />, owns: (pathname) => pathname.startsWith(paths.worlds) },
  {
    to: paths.exhibitions,
    label: "nav.exhibitions",
    icon: <Frame size={22} />,
    owns: (pathname) => pathname.startsWith(paths.exhibitions),
  },
];

/** A highlighter stroke behind the name of the space you are in. */
function Swipe() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 20"
      preserveAspectRatio="none"
      className="absolute inset-x-1 bottom-1 h-4 w-[calc(100%-0.5rem)] fill-none stroke-highlight"
    >
      <path d="M4 12C22 6 38 15 56 9s28 1 40-2" strokeWidth="11" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/**
 * The frame around every space: one slim bar on top, and on a phone the three spaces as a tab
 * bar under the thumb. The drawings get everything else.
 */
export function AppShell() {
  const { pathname } = useLocation();
  const { acting, openPicker } = useProfile();
  const { openSheet } = useImport();
  const { theme, toggle } = useTheme();
  const inStudio = SPACES[0]?.owns(pathname) ?? false;

  return (
    <div className="min-h-dvh pb-[calc(var(--tabbar-height)+env(safe-area-inset-bottom))] md:pb-0">
      <header className="sticky top-0 z-20 flex h-(--bar-height) items-center gap-1 bg-paper/92 px-3 backdrop-blur-md sm:px-4">
        <Link to={paths.studio} className="rounded-control px-1 font-display text-title font-extrabold tracking-tight">
          {t("app.name")}
        </Link>

        <nav aria-label={t("nav.label")} className="ml-5 hidden items-center gap-1 md:flex">
          {SPACES.map((space) => {
            const current = space.owns(pathname);
            return (
              <Link
                key={space.to}
                to={space.to}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "relative grid h-11 place-items-center rounded-control px-3 font-display text-lead font-semibold transition-colors",
                  current ? "text-ink" : "text-ink-muted hover:text-ink",
                )}
              >
                {current ? <Swipe /> : null}
                <span className="relative">{t(space.label)}</span>
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-1">
          {inStudio ? (
            <>
              {/* Wrappers carry the breakpoint: the buttons set their own display. */}
              <span className="hidden sm:block">
                <Button variant="primary" icon={<Plus size={20} />} onClick={openSheet}>
                  {t("wall.add")}
                </Button>
              </span>
              <span className="sm:hidden">
                <IconButton label={t("wall.add")} variant="primary" onClick={openSheet}>
                  <Plus size={22} />
                </IconButton>
              </span>
            </>
          ) : null}
          <IconButton label={theme === "dark" ? t("theme.toLight") : t("theme.toDark")} onClick={toggle}>
            {theme === "dark" ? <Sun size={20} /> : <Moon size={20} />}
          </IconButton>
          <button
            type="button"
            onClick={openPicker}
            aria-label={`${t("profile.acting", { name: acting.display_name })}. ${t("profile.change")}`}
            className="flex h-11 items-center gap-2 rounded-pill pr-1 pl-1 font-display font-semibold hover:bg-paper-sunk sm:pr-4"
          >
            <Avatar name={acting.display_name} />
            <span className="hidden max-w-32 truncate sm:block">{acting.display_name}</span>
          </button>
        </div>
      </header>

      <main>
        <Outlet />
      </main>

      <nav
        aria-label={t("nav.label")}
        className="fixed inset-x-0 bottom-0 z-20 flex h-[calc(var(--tabbar-height)+env(safe-area-inset-bottom))] border-t border-line bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
      >
        {SPACES.map((space) => {
          const current = space.owns(pathname);
          return (
            <Link
              key={space.to}
              to={space.to}
              aria-current={current ? "page" : undefined}
              className={cn(
                "relative flex flex-1 flex-col items-center justify-center gap-0.5 font-display text-small font-semibold -outline-offset-4",
                current ? "text-ink" : "text-ink-muted",
              )}
            >
              <span aria-hidden="true">{space.icon}</span>
              <span className="relative px-2">
                {current ? <Swipe /> : null}
                <span className="relative">{t(space.label)}</span>
              </span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
