import { cn } from "../lib/cn";

/** The first letter of a name, as a round mark. Decorative: the name is always shown or announced beside it. */
export function Avatar({ name, className }: { name: string; className?: string }) {
  const [first = "?"] = Array.from(name.trim());
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-9 shrink-0 place-items-center rounded-pill bg-accent-soft font-display font-bold text-accent-strong uppercase",
        className,
      )}
    >
      {first}
    </span>
  );
}
