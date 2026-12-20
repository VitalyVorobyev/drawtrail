import { Moon, Plus, Sun, Tag } from "lucide-react";
import { Link, Outlet, useMatch } from "react-router";

import { useReadOnly, useReadOnlyVisitor } from "../api/queries";
import { cn } from "../lib/cn";
import { t } from "../messages";
import { paths } from "../paths";
import { Avatar } from "../profile/Avatar";
import { useProfile } from "../profile/ProfileContext";
import { ShellNotices } from "../pwa/ShellNotices";
import { useImport } from "../studio/import/ImportContext";
import { Button, IconButton } from "../ui/Button";
import { ReplicaBanner } from "./ReplicaBanner";
import { useTheme } from "./theme";

const navLink = "flex h-11 items-center rounded-control px-2.5 font-display font-semibold text-ink-muted hover:text-ink";
// The highlighter marks where you are.
const navHere = "text-ink underline decoration-highlight decoration-4 underline-offset-8";

/**
 * The frame around the Studio: one slim bar on top with the two places (the wall and the tags),
 * the way in for new drawings, the look and who is here. The drawings get everything else.
 */
export function AppShell() {
  const { acting, openPicker } = useProfile();
  const { openSheet } = useImport();
  const { theme, toggle } = useTheme();
  const readOnly = useReadOnly();
  const readOnlyVisitor = useReadOnlyVisitor();
  const onTags = useMatch(paths.tags) !== null;

  return (
    // The page reaches under notches (`viewport-fit=cover`); the frame keeps clear of them.
    <div className="min-h-dvh pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
      <header className="sticky top-0 z-20 box-content flex h-(--bar-height) items-center gap-0.5 bg-paper/92 px-2.5 pt-[env(safe-area-inset-top)] backdrop-blur-md sm:gap-1 sm:px-4">
        <Link
          to={paths.studio}
          className="flex h-11 items-center rounded-control px-1 font-display text-title font-extrabold tracking-tight"
        >
          {t("app.name")}
        </Link>
        <nav aria-label={t("nav.label")} className="ml-0.5 flex items-center sm:ml-3">
          {/* On a phone the name above is the way home; the bar has no room to say it twice. */}
          <Link to={paths.studio} aria-current={onTags ? undefined : "page"} className={cn(navLink, "hidden sm:flex", !onTags && navHere)}>
            {t("nav.studio")}
          </Link>
          <Link
            to={paths.tags}
            aria-label={t("nav.tags")}
            title={t("nav.tags")}
            aria-current={onTags ? "page" : undefined}
            className={cn(navLink, "min-w-11 justify-center px-2 sm:px-2.5", onTags && navHere)}
          >
            <Tag size={20} aria-hidden="true" className="sm:hidden" />
            <span className="hidden sm:inline">{t("nav.tags")}</span>
          </Link>
        </nav>

        <div className="ml-auto flex items-center gap-0.5 sm:gap-1">
          {readOnly ? null : (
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
          )}
          <IconButton label={theme === "dark" ? t("theme.toLight") : t("theme.toDark")} onClick={toggle}>
            {theme === "dark" ? <Sun size={20} /> : <Moon size={20} />}
          </IconButton>
          {readOnlyVisitor ? null : (
            <button
              type="button"
              onClick={openPicker}
              className="flex h-11 items-center gap-2 rounded-pill pr-1 pl-1 font-display font-semibold hover:bg-paper-sunk sm:pr-4"
            >
              <Avatar name={acting.display_name} />
              {/* The name is read from the sentence below, which also says what the button does. */}
              <span aria-hidden="true" className="hidden max-w-32 truncate sm:block">
                {acting.display_name}
              </span>
              <span className="sr-only">{`${t("profile.acting", { name: acting.display_name })}. ${t("profile.change")}`}</span>
            </button>
          )}
        </div>
      </header>

      <ReplicaBanner />
      <ShellNotices />

      <main>
        <Outlet />
      </main>
    </div>
  );
}
