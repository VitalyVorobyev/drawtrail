import { Moon, Plus, Sun } from "lucide-react";
import { Link, Outlet } from "react-router";

import { useReadOnly } from "../api/queries";
import { t } from "../messages";
import { paths } from "../paths";
import { Avatar } from "../profile/Avatar";
import { useProfile } from "../profile/ProfileContext";
import { ShellNotices } from "../pwa/ShellNotices";
import { useImport } from "../studio/import/ImportContext";
import { Button, IconButton } from "../ui/Button";
import { ReplicaBanner } from "./ReplicaBanner";
import { useTheme } from "./theme";

/**
 * The frame around the Studio: one slim bar on top with the way in for new drawings, the look and
 * who is here. The drawings get everything else. (Worlds and Exhibitions are on hold; when they
 * come back, their navigation belongs here.)
 */
export function AppShell() {
  const { acting, openPicker } = useProfile();
  const { openSheet } = useImport();
  const { theme, toggle } = useTheme();
  const readOnly = useReadOnly();

  return (
    // The page reaches under notches (`viewport-fit=cover`); the frame keeps clear of them.
    <div className="min-h-dvh pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
      <header className="sticky top-0 z-20 box-content flex h-(--bar-height) items-center gap-1 bg-paper/92 px-3 pt-[env(safe-area-inset-top)] backdrop-blur-md sm:px-4">
        <Link to={paths.studio} className="rounded-control px-1 font-display text-title font-extrabold tracking-tight">
          {t("app.name")}
        </Link>

        <div className="ml-auto flex items-center gap-1">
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
