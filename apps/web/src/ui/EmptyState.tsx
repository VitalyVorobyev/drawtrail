import type { ReactNode } from "react";

import { cn } from "../lib/cn";

export interface EmptyStateProps {
  /** A drawing that sets the scene. Decorative. */
  art?: ReactNode;
  title: string;
  body?: string | undefined;
  /** What to do next: usually one button. */
  action?: ReactNode;
  /** A quiet line under everything, such as "not open yet". */
  note?: string;
  className?: string;
}

/** An empty screen that says what will live here and, where possible, how to start. */
export function EmptyState({ art, title, body, action, note, className }: EmptyStateProps) {
  return (
    <div className={cn("mx-auto flex max-w-xl flex-col items-center px-6 py-12 text-center sm:py-20", className)}>
      {art ? (
        <div aria-hidden="true" className="mb-8 w-full max-w-xs">
          {art}
        </div>
      ) : null}
      <h1 className="text-title sm:text-display">{title}</h1>
      {body ? <p className="mt-4 max-w-[52ch] text-lead text-ink-muted">{body}</p> : null}
      {action ? <div className="mt-8">{action}</div> : null}
      {note ? <p className="mt-8 text-small text-ink-muted">{note}</p> : null}
    </div>
  );
}
