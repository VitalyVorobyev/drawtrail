import { CheckCheck, Tag, Trash2, X } from "lucide-react";

import { t } from "../messages";
import { Button, IconButton } from "../ui/Button";

export interface SelectionBarProps {
  /** How many works are picked. */
  count: number;
  /** Something is being done to the picked works; the bar waits. */
  busy: boolean;
  onSelectAll: () => void;
  onTag: () => void;
  onTrash: () => void;
  onDone: () => void;
}

/**
 * What can be done with the picked works. Sits at the bottom edge, where a thumb is, while the
 * wall is in select mode: how many, pick everything shown, tag them, move them to the trash,
 * and the way out.
 */
export function SelectionBar({ count, busy, onSelectAll, onTag, onTrash, onDone }: SelectionBarProps) {
  const none = count === 0;
  return (
    <div
      role="toolbar"
      aria-label={t("select.bar")}
      className="animate-sheet-up fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+0.5rem)] z-30 flex items-center gap-1 rounded-panel border-2 border-line bg-paper-raised p-1.5 shadow-lift md:inset-x-auto md:right-5 md:bottom-5"
    >
      <IconButton label={t("select.done")} onClick={onDone}>
        <X size={22} />
      </IconButton>
      <p aria-live="polite" className="min-w-0 flex-1 truncate px-1 font-display font-semibold md:min-w-32">
        {none ? t("select.hint") : t("select.count", { count })}
      </p>
      {/* Wrappers carry the breakpoint: the buttons set their own display. */}
      <span className="hidden sm:block">
        <Button variant="quiet" icon={<CheckCheck size={18} />} disabled={busy} onClick={onSelectAll}>
          {t("select.all")}
        </Button>
      </span>
      <span className="sm:hidden">
        <IconButton label={t("select.all")} disabled={busy} onClick={onSelectAll}>
          <CheckCheck size={20} />
        </IconButton>
      </span>
      <Button variant="primary" icon={<Tag size={18} />} disabled={none || busy} onClick={onTag}>
        {t("select.tag")}
      </Button>
      <IconButton label={t("select.trash")} disabled={none || busy} onClick={onTrash} className="text-danger">
        <Trash2 size={20} />
      </IconButton>
    </div>
  );
}
