import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";

import { cn } from "../lib/cn";

export type ButtonVariant = "primary" | "soft" | "quiet" | "stage";

const base =
  "inline-flex shrink-0 items-center justify-center gap-2 font-display font-semibold select-none " +
  "transition-[background-color,color,transform] duration-150 active:scale-[0.97] " +
  "disabled:opacity-50 disabled:active:scale-100";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-accent text-accent-ink hover:bg-accent-strong",
  soft: "bg-paper-sunk text-ink hover:bg-accent-soft",
  quiet: "bg-transparent text-ink hover:bg-paper-sunk",
  // On the viewer's dark room, in both themes.
  stage: "bg-stage-raised text-stage-ink hover:bg-stage-ink hover:text-stage focus-visible:outline-stage-ink",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "md" | "sm";
  /** An icon before the label. Decorative: the label names the button. */
  icon?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

/** A labelled button. 44 px tall by default, so it is easy to hit on a tablet. */
export function Button({ variant = "soft", size = "md", icon, className, children, type = "button", ref, ...rest }: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        base,
        variants[variant],
        size === "md" ? "h-11 rounded-control px-4 text-body" : "h-9 rounded-control px-3 text-small pointer-coarse:h-11",
        className,
      )}
      {...rest}
    >
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      {children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "children"> {
  /** What the button does, for assistive technology and the tooltip. Required: there is no visible text. */
  label: string;
  variant?: ButtonVariant;
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

/** A square button that shows only an icon. */
export function IconButton({ label, variant = "quiet", className, children, type = "button", ref, ...rest }: IconButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={cn(base, variants[variant], "size-11 rounded-pill", className)}
      {...rest}
    >
      <span aria-hidden="true" className="contents">
        {children}
      </span>
    </button>
  );
}
