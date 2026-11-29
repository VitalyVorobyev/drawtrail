import { cn } from "../lib/cn";

/** A quiet "working on it" mark. `label` is announced; without one it is decorative. */
export function Spinner({ label, className }: { label?: string; className?: string }) {
  return (
    <span
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("inline-block", className)}
    >
      <svg viewBox="0 0 24 24" className="size-6 animate-spin" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
        <path d="M12 3a9 9 0 1 0 9 9" />
      </svg>
    </span>
  );
}
