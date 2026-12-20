import { ArrowDownWideNarrow, Calendar, Heart, LayoutList, SlidersHorizontal, SquareCheckBig, Tags, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import { useReadOnlyVisitor, useTags } from "../api/queries";
import type { WallFilters } from "../api/queries";
import { cn } from "../lib/cn";
import { t } from "../messages";
import { paths } from "../paths";
import { useProfile } from "../profile/ProfileContext";
import { TagDot } from "../tags/TagDot";
import { tagKey } from "../tags/tagLogic";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Field";
import { Sheet } from "../ui/Sheet";
import { NO_FILTERS, isFiltered } from "./filters";

const barButtonClass =
  "relative flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-control border-2 px-2.5 font-display text-small font-semibold whitespace-nowrap transition-colors sm:px-3";
const toggleOn = "border-accent bg-accent-soft text-ink";
const toggleOff = "border-line text-ink hover:border-accent";

const chipClass =
  "flex h-11 shrink-0 items-center gap-2 rounded-control border-2 px-3 font-display text-small font-semibold whitespace-nowrap transition-colors";

interface BarToggleProps {
  on: boolean;
  label: string;
  onClick: () => void;
  icon: ReactNode;
  children?: ReactNode;
}

/** A single-DOM-node toolbar button: icon-only on phones, icon + label on wider screens. */
function BarToggle({ on, label, onClick, icon, children }: BarToggleProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={on}
      onClick={onClick}
      className={cn(barButtonClass, on ? toggleOn : toggleOff)}
    >
      <span aria-hidden="true" className={cn("flex", on && "text-accent")}>
        {icon}
      </span>
      <span className="hidden sm:inline">{children ?? label}</span>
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
 * Mobile-first wall toolbar: one non-scrolling row of 44×44 px icon controls (with labels on
 * wider screens) backed by a Filter & Order sheet for artist, tags and "without tags".
 * Active filters stay visible as removable chips underneath. Kept in the address.
 */
export function WallFilterBar({ filters, onChange, selecting = false, onSelect }: WallFilterBarProps) {
  const { profiles } = useProfile();
  const readOnlyVisitor = useReadOnlyVisitor();
  const tags = useTags();
  const [sheetOpen, setSheetOpen] = useState(false);

  const known = tags.data ?? [];
  const chosen = new Set(filters.tags.map(tagKey));
  const artistProfile = filters.artist ? profiles.find((profile) => profile.id === filters.artist) : undefined;
  const activeSheetCount = (filters.artist ? 1 : 0) + filters.tags.length + (filters.untagged ? 1 : 0);
  const canClear = isFiltered(filters) || filters.sort !== "imported" || filters.group;
  const sortLabel = t(`filters.sort.${filters.sort}`);
  const filtersButtonLabel = activeSheetCount > 0 ? t("filters.activeCount", { count: activeSheetCount }) : t("filters.open");

  const toggleTag = (label: string) => {
    const key = tagKey(label);
    const next = chosen.has(key) ? filters.tags.filter((other) => tagKey(other) !== key) : [...filters.tags, label];
    onChange({ tags: next, untagged: false });
  };

  return (
    <div role="group" aria-label={t("filters.label")}>
      <div className="flex items-center gap-1.5 px-1 pt-1 pb-2 sm:gap-2">
        <button
          type="button"
          aria-label={filtersButtonLabel}
          title={filtersButtonLabel}
          aria-expanded={sheetOpen}
          onClick={() => setSheetOpen(true)}
          className={cn(barButtonClass, activeSheetCount > 0 ? toggleOn : toggleOff)}
        >
          <span aria-hidden="true" className={cn("flex", activeSheetCount > 0 && "text-accent")}>
            <SlidersHorizontal size={18} />
          </span>
          <span className="hidden sm:inline">{t("filters.open")}</span>
          {activeSheetCount > 0 ? (
            <span
              aria-hidden="true"
              className="grid min-w-5 place-items-center rounded-pill bg-accent px-1.5 text-small leading-5 font-bold text-accent-ink"
            >
              {activeSheetCount}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          aria-label={t("filters.sort.toggle", { current: sortLabel })}
          title={sortLabel}
          aria-pressed={filters.sort === "created"}
          onClick={() => onChange({ sort: filters.sort === "imported" ? "created" : "imported" })}
          className={cn(barButtonClass, filters.sort === "created" ? toggleOn : toggleOff)}
        >
          <span aria-hidden="true" className={cn("flex", filters.sort === "created" && "text-accent")}>
            {filters.sort === "created" ? <Calendar size={18} /> : <ArrowDownWideNarrow size={18} />}
          </span>
          <span className="hidden sm:inline">{sortLabel}</span>
        </button>

        {readOnlyVisitor ? null : (
          <BarToggle
            on={filters.favorite}
            label={t("filters.favorites")}
            onClick={() => onChange({ favorite: !filters.favorite })}
            icon={<Heart size={18} fill={filters.favorite ? "currentColor" : "none"} />}
          />
        )}

        {known.length > 0 || filters.group ? (
          <BarToggle
            on={filters.group}
            label={t("filters.group")}
            onClick={() => onChange({ group: !filters.group })}
            icon={<LayoutList size={18} />}
          />
        ) : null}

        <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
          {onSelect ? <BarToggle on={selecting} label={t("select.start")} onClick={onSelect} icon={<SquareCheckBig size={18} />} /> : null}
          {readOnlyVisitor ? null : (
            <Link
              to={paths.trash}
              aria-label={t("trash.title")}
              title={t("trash.title")}
              className="flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-control px-2.5 font-display text-small font-semibold text-ink-muted hover:bg-paper-sunk hover:text-ink sm:px-3"
            >
              <Trash2 size={18} aria-hidden="true" />
              <span className="hidden sm:inline">{t("trash.title")}</span>
            </Link>
          )}
        </div>
      </div>

      {/* Active filter chips stay visible and individually removable in one tap. */}
      {filters.artist || filters.untagged || filters.tags.length > 0 ? (
        <div className="flex flex-wrap gap-2 px-1 pb-2">
          {filters.artist ? (
            <div className={cn(chipClass, toggleOn, "gap-1.5 pr-0")}>
              <span className="max-w-40 truncate">{artistProfile?.display_name ?? t("viewer.unknownArtist")}</span>
              <button
                type="button"
                aria-label={t("filters.artist.clear", { name: artistProfile?.display_name ?? t("viewer.unknownArtist") })}
                onClick={() => onChange({ artist: null })}
                className="grid size-11 place-items-center rounded-control text-ink-muted hover:text-ink"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {filters.untagged ? (
            <div className={cn(chipClass, toggleOn, "gap-1.5 pr-0")}>
              <Tags size={16} aria-hidden="true" className="text-accent" />
              <span>{t("filters.untagged")}</span>
              <button
                type="button"
                aria-label={t("filters.untagged.clear")}
                onClick={() => onChange({ untagged: false })}
                className="grid size-11 place-items-center rounded-control text-ink-muted hover:text-ink"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {filters.tags.length > 0 ? (
            <ul aria-label={t("filters.tags.current")} className="flex flex-wrap gap-2">
              {filters.tags.map((label) => (
                <li key={tagKey(label)} className={cn(chipClass, toggleOn, "gap-1.5 pr-0")}>
                  <TagDot color={known.find((tag) => tagKey(tag.label) === tagKey(label))?.color} />
                  <span className="max-w-40 truncate">{label}</span>
                  <button
                    type="button"
                    aria-label={t("filters.tag.clear", { tag: label })}
                    onClick={() => onChange({ tags: filters.tags.filter((other) => tagKey(other) !== tagKey(label)) })}
                    className="grid size-11 place-items-center rounded-control text-ink-muted hover:text-ink"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <Sheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        title={t("filters.sheet.title")}
        footer={
          <>
            {canClear ? (
              <Button variant="quiet" className="mr-auto" onClick={() => onChange(NO_FILTERS)}>
                {t("filters.clear")}
              </Button>
            ) : null}
            <Button variant="primary" onClick={() => setSheetOpen(false)}>
              {t("filters.sheet.done")}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          <Segmented
            label={t("filters.sort")}
            value={filters.sort}
            options={[
              { value: "imported", label: t("filters.sort.imported") },
              { value: "created", label: t("filters.sort.created") },
            ]}
            onChange={(sort) => onChange({ sort })}
          />

          {profiles.length > 1 ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-small font-medium text-ink-muted">{t("filters.artist")}</legend>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  aria-pressed={filters.artist === null}
                  onClick={() => onChange({ artist: null })}
                  className={cn(chipClass, filters.artist === null ? toggleOn : toggleOff)}
                >
                  {t("filters.artist.all")}
                </button>
                {profiles.map((profile) => {
                  const active = filters.artist === profile.id;
                  return (
                    <button
                      key={profile.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChange({ artist: active ? null : profile.id })}
                      className={cn(chipClass, active ? toggleOn : toggleOff)}
                    >
                      {profile.display_name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ) : null}

          {known.length > 0 || filters.untagged ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-small font-medium text-ink-muted">{t("filters.tag")}</legend>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  aria-pressed={filters.untagged}
                  onClick={() => onChange({ untagged: !filters.untagged, tags: [] })}
                  className={cn(chipClass, filters.untagged ? toggleOn : toggleOff)}
                >
                  <Tags size={16} aria-hidden="true" className={cn(filters.untagged && "text-accent")} />
                  {t("filters.untagged")}
                </button>
                {known.map((tag) => {
                  const active = chosen.has(tagKey(tag.label));
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleTag(tag.label)}
                      className={cn(chipClass, active ? toggleOn : toggleOff)}
                    >
                      <TagDot color={tag.color} />
                      <span>{t("filters.tag.option", { tag: tag.label, count: tag.artwork_count })}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ) : null}
        </div>
      </Sheet>
    </div>
  );
}
