import { cn } from "../lib/cn";

export interface DropOverlayProps {
  message: string;
  /** `page`: over the whole page. `stage`: over the viewer's dark stage, inside its relative box. */
  surface?: "page" | "stage";
}

/** Says what dropping files here will do, while files are dragged over. Never takes the pointer, so the drop still lands. */
export function DropOverlay({ message, surface = "page" }: DropOverlayProps) {
  const onStage = surface === "stage";
  return (
    <div
      className={cn(
        "animate-fade-in pointer-events-none inset-0 grid place-items-center bg-scrim p-4",
        onStage ? "absolute z-10" : "fixed z-30",
      )}
    >
      <p
        className={cn(
          "rounded-panel border-4 border-dashed px-8 py-6 text-center font-display text-title font-bold",
          onStage ? "border-stage-ink bg-stage-raised" : "border-accent bg-paper-raised text-ink shadow-lift",
        )}
      >
        {message}
      </p>
    </div>
  );
}
