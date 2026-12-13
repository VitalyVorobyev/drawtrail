import type { ButtonHTMLAttributes, ReactNode } from "react";

import { cn } from "../lib/cn";

/** `info`: the app's own news (a copy, an update). `danger`: something is out of reach. */
export type BannerTone = "info" | "danger";

const tones: Record<BannerTone, { page: string; stage: string }> = {
  info: { page: "bg-accent-soft text-ink", stage: "bg-stage-raised text-stage-ink" },
  danger: { page: "bg-danger-soft text-ink", stage: "bg-stage-raised text-stage-ink" },
};

export interface BannerProps {
  tone?: BannerTone;
  /** On the viewer's dark room instead of the page. */
  onStage?: boolean;
  /** A small decorative icon before the text. */
  icon?: ReactNode;
  /** The first words, in the display face. */
  title: string;
  /** The rest of the sentence: text, and links made with `BannerLink`. */
  children?: ReactNode;
  /** One button at the end: a `BannerButton`. */
  action?: ReactNode;
}

/**
 * A strip across the top of the page that says one thing about the app (not about a work): this
 * is a copy, the studio is out of reach, a new version is ready. Quiet, never a modal. Announced
 * politely (`role="status"`). The shell's banners are all this one.
 */
export function Banner({ tone = "info", onStage = false, icon, title, children, action }: BannerProps) {
  return (
    <div
      role="status"
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 text-small", onStage ? tones[tone].stage : tones[tone].page)}
    >
      {icon ? (
        <span aria-hidden="true" className="flex shrink-0">
          {icon}
        </span>
      ) : null}
      <p className="min-w-0 flex-1">
        <span className="font-display font-semibold">{title}</span>
        {children ? <> {children}</> : null}
      </p>
      {action}
    </div>
  );
}

export interface BannerButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: ReactNode;
  onStage?: boolean;
}

/** The banner's one button: 44 px tall under a finger, raised off the strip. */
export function BannerButton({ icon, onStage = false, className, children, type = "button", ...rest }: BannerButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "flex h-9 shrink-0 items-center gap-2 rounded-control px-3 font-display font-semibold select-none disabled:opacity-60 pointer-coarse:h-11",
        onStage ? "bg-stage text-stage-ink focus-visible:outline-stage-ink" : "bg-paper-raised text-ink hover:bg-paper",
        className,
      )}
      {...rest}
    >
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      {children}
    </button>
  );
}

export interface BannerLinkProps {
  href: string;
  icon?: ReactNode;
  children: ReactNode;
}

/** A link inside a banner's sentence. */
export function BannerLink({ href, icon, children }: BannerLinkProps) {
  return (
    <a href={href} className="inline-flex items-center gap-1 font-display font-semibold whitespace-nowrap underline underline-offset-4">
      {children}
      {icon ? <span aria-hidden="true">{icon}</span> : null}
    </a>
  );
}
