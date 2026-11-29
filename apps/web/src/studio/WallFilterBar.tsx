import { Heart, Trash2 } from "lucide-react";
import { useId } from "react";
import { Link } from "react-router";

import { useTags } from "../api/queries";
import type { WallFilters } from "../api/queries";
import { cn } from "../lib/cn";
import { t } from "../messages";
import { paths } from "../paths";
import { useProfile } from "../profile/ProfileContext";
import { Segmented } from "../ui/Field";

const selectClass =
  "h-11 max-w-44 shrink-0 rounded-control border-2 border-line bg-paper px-2 font-display text-small font-semibold text-ink focus:border-accent";

export interface WallFilterBarProps {
  filters: WallFilters;
  /** Called with the part that changed. */
  onChange: (change: Partial<WallFilters>) => void;
}

/** How the wall is ordered and narrowed: order, my favourites, one artist, one tag. Kept in the address. */
export function WallFilterBar({ filters, onChange }: WallFilterBarProps) {
  const { profiles } = useProfile();
  const tags = useTags();
  const artistId = useId();
  const tagId = useId();
  // A tag from a shared link that no work carries any more still shows, so it can be cleared.
  const tagOptions = tags.data ?? [];
  const tagKnown = filters.tag === null || tagOptions.some((tag) => tag.label.toLocaleLowerCase() === filters.tag?.toLocaleLowerCase());

  return (
    <div
      role="group"
      aria-label={t("filters.label")}
      className="-mx-2 flex items-center gap-2 overflow-x-auto px-3 pt-1 pb-3 sm:mx-0 sm:flex-wrap sm:px-1"
    >
      <Segmented
        hideLabel
        label={t("filters.sort")}
        value={filters.sort}
        options={[
          { value: "imported", label: t("filters.sort.imported") },
          { value: "created", label: t("filters.sort.created") },
        ]}
        onChange={(sort) => onChange({ sort })}
        className="w-60 shrink-0"
      />
      <button
        type="button"
        aria-pressed={filters.favorite}
        onClick={() => onChange({ favorite: !filters.favorite })}
        className={cn(
          "flex h-11 shrink-0 items-center gap-2 rounded-control border-2 px-3 font-display text-small font-semibold whitespace-nowrap transition-colors",
          filters.favorite ? "border-accent bg-accent-soft text-ink" : "border-line text-ink hover:border-accent",
        )}
      >
        <Heart
          size={18}
          aria-hidden="true"
          fill={filters.favorite ? "currentColor" : "none"}
          className={filters.favorite ? "text-accent" : undefined}
        />
        {t("filters.favorites")}
      </button>
      {profiles.length > 1 ? (
        <>
          <label htmlFor={artistId} className="sr-only">
            {t("filters.artist")}
          </label>
          <select
            id={artistId}
            value={filters.artist ?? ""}
            onChange={(event) => onChange({ artist: event.target.value || null })}
            className={cn(selectClass, filters.artist && "border-accent! bg-accent-soft!")}
          >
            <option value="">{t("filters.artist.all")}</option>
            {profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.display_name}
              </option>
            ))}
          </select>
        </>
      ) : null}
      {tagOptions.length > 0 || filters.tag ? (
        <>
          <label htmlFor={tagId} className="sr-only">
            {t("filters.tag")}
          </label>
          <select
            id={tagId}
            value={filters.tag ?? ""}
            onChange={(event) => onChange({ tag: event.target.value || null })}
            className={cn(selectClass, filters.tag && "border-accent! bg-accent-soft!")}
          >
            <option value="">{t("filters.tag.all")}</option>
            {filters.tag && !tagKnown ? <option value={filters.tag}>{filters.tag}</option> : null}
            {tagOptions.map((tag) => (
              <option key={tag.id} value={tag.label}>
                {t("filters.tag.option", { tag: tag.label, count: tag.artwork_count })}
              </option>
            ))}
          </select>
        </>
      ) : null}
      <Link
        to={paths.trash}
        className="ml-auto flex h-11 shrink-0 items-center gap-2 rounded-control px-3 font-display text-small font-semibold text-ink-muted hover:bg-paper-sunk hover:text-ink"
      >
        <Trash2 size={18} aria-hidden="true" />
        {t("trash.title")}
      </Link>
    </div>
  );
}
