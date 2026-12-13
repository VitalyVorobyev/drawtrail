import { X } from "lucide-react";
import { useSyncExternalStore } from "react";

import { cn } from "../lib/cn";
import { t } from "../messages";
import { dismissToast, getToasts, subscribeToasts } from "./toast";
import type { ToastTone } from "./toast";

const tones: Record<ToastTone, string> = {
  info: "border-line",
  ok: "border-ok",
  danger: "border-danger",
};

/** Where toasts appear: above the capture button on a phone, bottom-left elsewhere. Mounted once. */
export function Toaster() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getToasts);
  return (
    <section
      aria-label={t("common.notifications")}
      className="pointer-events-none fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5.75rem)] z-[60] flex flex-col items-center gap-2 md:inset-x-auto md:bottom-5 md:left-5 md:items-start"
    >
      <ol aria-live="polite" className="contents">
        {toasts.map((toast) => (
          <li
            key={toast.id}
            className={cn(
              "animate-sheet-up pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-control border-2 bg-paper-raised py-2 pr-1 pl-4 text-ink shadow-lift",
              tones[toast.tone],
            )}
          >
            <p className="min-w-0 flex-1 py-1">{toast.message}</p>
            {toast.action ? (
              <button
                type="button"
                className="h-9 shrink-0 rounded-control px-3 pointer-coarse:h-11 font-display font-semibold text-accent hover:bg-accent-soft"
                onClick={() => {
                  toast.action?.run();
                  dismissToast(toast.id);
                }}
              >
                {toast.action.label}
              </button>
            ) : null}
            <button
              type="button"
              aria-label={t("common.close")}
              className="grid size-9 pointer-coarse:size-11 shrink-0 place-items-center rounded-pill text-ink-muted hover:bg-paper-sunk hover:text-ink"
              onClick={() => dismissToast(toast.id)}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
