import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/cn";
import { t } from "../messages";
import { IconButton } from "./Button";

export interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** One line under the title, also the dialog's accessible description. */
  description?: string | undefined;
  children: ReactNode;
  /** Pinned under the scrolling content: the sheet's main actions. */
  footer?: ReactNode;
  /** Hide the close button and ignore Escape and outside presses, for a choice that must be made. */
  required?: boolean;
  className?: string;
}

/**
 * A modal surface: slides up from the bottom edge on a phone, sits in the middle of larger
 * screens. Focus is trapped inside and returns to the opener on close (Radix Dialog).
 */
export function Sheet({ open, onOpenChange, title, description, children, footer, required = false, className }: SheetProps) {
  const block = (event: Event) => {
    if (required) event.preventDefault();
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="animate-fade-in fixed inset-0 z-40 bg-scrim" />
        <Dialog.Content
          onEscapeKeyDown={block}
          onPointerDownOutside={block}
          onInteractOutside={block}
          {...(description ? {} : { "aria-describedby": undefined })}
          className={cn(
            "animate-sheet-up fixed z-50 flex max-h-[min(88dvh,44rem)] flex-col bg-paper-raised text-ink shadow-lift outline-none",
            "inset-x-0 bottom-0 rounded-t-panel pb-[env(safe-area-inset-bottom)]",
            "sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[min(32rem,calc(100vw-3rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-panel sm:pb-0",
            className,
          )}
        >
          <header className="flex items-start gap-3 px-5 pt-5 pb-3">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-title">{title}</Dialog.Title>
              {description ? <Dialog.Description className="mt-1 text-ink-muted">{description}</Dialog.Description> : null}
            </div>
            {required ? null : (
              <Dialog.Close asChild>
                <IconButton label={t("common.close")} className="-mt-1 -mr-2">
                  <X size={22} />
                </IconButton>
              </Dialog.Close>
            )}
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-2 pb-5">{children}</div>
          {footer ? <footer className="flex items-center justify-end gap-3 border-t border-line px-5 py-3">{footer}</footer> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
