import { Heart, LayoutList, SquareCheckBig, Tags, Trash2, X } from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import { useTags } from "../api/queries";
import type { WallFilters } from "../api/queries";
import { cn } from "../lib/cn";
import { t } from "../messages";
import { paths } from "../paths";
import { useProfile } from "../profile/ProfileContext";
import { TagDot } from "../tags/TagDot";
import { tagKey } from "../tags/tagLogic";
import { Segmented } from "../ui/Field";

const selectClass =
  "h-11 max-w-44 shrink-0 rounded-control border-2 border-line bg-paper px-2 font-display text-small font-semibold text-ink focus:border-accent";

const toggleClass =
  "flex h-11 shrink-0 items-center gap-2 rounded-control border-2 px-3 font-display text-small font-semibold whitespace-nowrap transition-colors";
const toggleOn = "border-accent bg-accent-soft text-ink";
const toggleOff = "border-line text-ink hover:border-accent";

interface ToggleProps {
  on: boolean;
  onClick: () => void;
  icon: ReactNode;
  children: ReactNode;
}

/** A filter that is either on or off. */
function Toggle({ on, onClick, icon, children }: ToggleProps) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn(toggleClass, on ? toggleOn : toggleOff)}>
      <span aria-hidden="true" className={cn("flex", on && "text-accent")}>
        {icon}
      </span>
      {children}
    </button>
  );
}

export interface WallFilterBarProps {
  filters: WallFilters;
  /** Called with the part that changed. */
  onChange: (change: Partial<WallFilters>) => void;
  /** The wall is in select mode. */
  selecting?: boolean;
  /** Turns select mode on or off. Left out where nothing can be selected. */
  onSelect?: (() => void) | undefined;
}

/**
 * How the wall is ordered, grouped and narrowed: order, sections per tag, my favourites, one
 * artist, any number of tags (a drawing must carry all of them), or the drawings without tags.
 * Kept in the address.
 */
export function WallFilterBar({ filters, onChange, selecting = false, onSelect }: WallFilterBarProps) {
  const { profiles } = useProfile();
  const tags = useTags();
  const artistId = useId();
  const tagId = useId();
  const known = tags.data ?? [];
  const chosen = new Set(filters.tags.map(tagKey));
  const offered = known.filter((tag) => !chosen.has(tagKey(tag.label)));

  return (
    <div role="group" aria-label={t("filters.label")}>
      <div className="-mx-2 flex items-center gap-2 overflow-x-auto px-3 pt-1 pb-3 sm:mx-0 sm:flex-wrap sm:px-1">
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
        <Toggle
          on={filters.favorite}
          onClick={() => onChange({ favorite: !filters.favorite })}
          icon={<Heart size={18} fill={filters.favorite ? "currentColor" : "none"} />}
        >
          {t("filters.favorites")}
        </Toggle>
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

        {offered.length > 0 ? (
          <>
            <label htmlFor={tagId} className="sr-only">
              {filters.tags.length > 0 ? t("filters.tag.more") : t("filters.tag")}
            </label>
            {/* Picks one more tag; the choice moves into the chips, so this always reads as the invitation. */}
            <select
              id={tagId}
              value=""
              onChange={(event) => {
                if (event.target.value) onChange({ tags: [...filters.tags, event.target.value], untagged: false });
              }}
              className={selectClass}
            >
              <option value="">{filters.tags.length > 0 ? t("filters.tag.more") : t("filters.tag.all")}</option>
              {offered.map((tag) => (
                <option key={tag.id} value={tag.label}>
                  {t("filters.tag.option", { tag: tag.label, count: tag.artwork_count })}
                </option>
              ))}
            </select>
          </>
        ) : null}
        {known.length > 0 || filters.untagged ? (
          <Toggle on={filters.untagged} onClick={() => onChange({ untagged: !filters.untagged, tags: [] })} icon={<Tags size={18} />}>
            {t("filters.untagged")}
          </Toggle>
        ) : null}
        {known.length > 0 || filters.group ? (
          <Toggle on={filters.group} onClick={() => onChange({ group: !filters.group })} icon={<LayoutList size={18} />}>
            {t("filters.group")}
          </Toggle>
        ) : null}

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {onSelect ? (
            <Toggle on={selecting} onClick={onSelect} icon={<SquareCheckBig size={18} />}>
              {t("select.start")}
            </Toggle>
          ) : null}
          <Link
            to={paths.trash}
            className="flex h-11 shrink-0 items-center gap-2 rounded-control px-3 font-display text-small font-semibold text-ink-muted hover:bg-paper-sunk hover:text-ink"
          >
            <Trash2 size={18} aria-hidden="true" />
            {t("trash.title")}
          </Link>
        </div>
      </div>

      {/* Each tag the wall is narrowed to, with its own way out, on a line of its own: on a phone
          the controls above scroll sideways, and what the wall is narrowed to must stay in sight.
          A tag from a shared link that no longer exists still shows, so it can be cleared. */}
      {filters.tags.length > 0 ? (
        <ul aria-label={t("filters.tags.current")} className="flex flex-wrap gap-2 px-1 pb-3">
          {filters.tags.map((label) => (
            <li key={tagKey(label)} className={cn(toggleClass, toggleOn, "gap-1.5 pr-0")}>
              <TagDot color={known.find((tag) => tagKey(tag.label) === tagKey(label))?.color} />
              <span className="max-w-40 truncate">{label}</span>
              <button
                type="button"
                aria-label={t("filters.tag.clear", { tag: label })}
                onClick={() => onChange({ tags: filters.tags.filter((other) => tagKey(other) !== tagKey(label)) })}
                className="grid size-10 place-items-center rounded-control text-ink-muted hover:text-ink"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
