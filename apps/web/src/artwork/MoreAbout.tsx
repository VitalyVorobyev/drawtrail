import { ChevronDown } from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";

import { cn } from "../lib/cn";
import { t } from "../messages";

export interface MoreAboutProps {
  open: boolean;
  onToggle: (open: boolean) => void;
  /** What is inside, in a few words (`moreHints`); shown while it is folded, so nothing is lost out of sight. */
  hints: readonly string[];
  children: ReactNode;
}

/** "More about this drawing": everything past the essentials behind one disclosure. */
export function MoreAbout({ open, onToggle, hints, children }: MoreAboutProps) {
  const bodyId = useId();
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => onToggle(!open)}
        className="flex min-h-14 w-full items-center gap-3 rounded-control border-2 border-line px-4 py-2 text-left hover:border-accent"
      >
        <span className="min-w-0 flex-1">
          <span className="block font-display font-semibold">{t("details.more")}</span>
          {hints.length > 0 ? <span className="block text-small text-ink-muted">{hints.join(" · ")}</span> : null}
        </span>
        <ChevronDown aria-hidden="true" size={20} className={cn("shrink-0 text-ink-muted transition-transform", open && "rotate-180")} />
      </button>
      <div id={bodyId} className="mt-5 flex flex-col gap-6" hidden={!open}>
        {open ? children : null}
      </div>
    </section>
  );
}
