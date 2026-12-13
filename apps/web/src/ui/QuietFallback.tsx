import { cn } from "../lib/cn";
import { Spinner } from "./Spinner";

/**
 * What stands in while a part of the app loads: nothing at all for a moment (from the device's
 * own copy it is over before it shows), then a small spinner.
 */
export function QuietFallback({ label, className }: { label: string; className?: string }) {
  return (
    <div className={cn("animate-fade-in-late grid min-h-0 flex-1 place-items-center", className)}>
      <Spinner label={label} className="text-stage-ink-muted" />
    </div>
  );
}
