import type { Profile } from "../api/types";
import { cn } from "../lib/cn";
import { Avatar } from "./Avatar";

export interface ArtistChipsProps {
  profiles: readonly Profile[];
  value: string;
  onChange: (id: string) => void;
  /** The group's name, read out and, unless `hideLegend`, shown above the chips. */
  legend: string;
  hideLegend?: boolean;
  /** Radio group name; unique on the page. */
  name: string;
  /** `paper` on the ordinary surfaces, `stage` on the dark capture screen. */
  tone?: "paper" | "stage";
}

/** Whose drawings these are: one chip per profile. The same on the capture screen, in the import sheet and on the setup page. */
export function ArtistChips({ profiles, value, onChange, legend, hideLegend = false, name, tone = "paper" }: ArtistChipsProps) {
  const stage = tone === "stage";
  return (
    <fieldset>
      <legend className={hideLegend ? "sr-only" : "mb-2 text-small font-medium text-ink-muted"}>{legend}</legend>
      <div className={cn("flex gap-2", stage ? "overflow-x-auto p-1" : "flex-wrap")}>
        {profiles.map((profile) => {
          const checked = profile.id === value;
          return (
            <label
              key={profile.id}
              className={cn(
                "flex shrink-0 cursor-pointer items-center gap-2 rounded-pill border-2 py-1 pl-1 font-display font-semibold",
                "has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2",
                stage
                  ? "h-10 pointer-coarse:h-11 pr-3 text-small has-[:focus-visible]:outline-stage-ink"
                  : "h-11 pr-4 has-[:focus-visible]:outline-accent",
                stage
                  ? checked
                    ? "border-stage-ink bg-stage"
                    : "border-transparent text-stage-ink-muted"
                  : checked
                    ? "border-accent bg-accent-soft"
                    : "border-line hover:border-accent",
              )}
            >
              <input
                type="radio"
                name={name}
                value={profile.id}
                checked={checked}
                onChange={() => onChange(profile.id)}
                className="sr-only"
              />
              <Avatar name={profile.display_name} className={stage ? "size-7 text-small" : "size-8"} />
              <span className={cn("truncate", stage ? "max-w-32" : "max-w-40")}>{profile.display_name}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
