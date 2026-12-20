import { Crop, Heart, Trash2 } from "lucide-react";
import { useId, useState } from "react";

import { useArtworkWrite, useTags } from "../api/queries";
import { patchArtwork, putTags } from "../api/studio";
import type { ArtworkDetail, ArtworkPatch, ArtworkState, Origin } from "../api/types";
import { cn } from "../lib/cn";
import { ageAt, formatAge, formatPartialDate } from "../lib/dates";
import { MORE_KEY, readStored, writeStored } from "../lib/storage";
import { t } from "../messages";
import { useProfile } from "../profile/ProfileContext";
import { Button, IconButton } from "../ui/Button";
import { CommitField, Segmented, inputClass, labelClass } from "../ui/Field";
import { Attachments } from "./Attachments";
import { Comments } from "./Comments";
import { DateEditor } from "./DateEditor";
import { MoreAbout } from "./MoreAbout";
import { moreHints } from "./moreHints";
import { PagesSection } from "./PagesSection";
import type { useAddPages } from "./PagesSection";
import { StoryPanel } from "./StoryPanel";
import { TagInput } from "./TagInput";

const STATES: readonly ArtworkState[] = ["in_progress", "finished"];
const ORIGINS: readonly Origin[] = ["paper", "digital", "mixed"];
const MEDIA = [
  "pencil",
  "colouredPencil",
  "marker",
  "pen",
  "ink",
  "watercolour",
  "paint",
  "crayon",
  "pastel",
  "collage",
  "digital",
] as const;

export interface InfoPanelProps {
  detail: ArtworkDetail;
  currentPageId: string | null;
  onSelectPage: (pageId: string) => void;
  onStraighten: (pageId: string) => void;
  onDelete: () => void;
  addPages: ReturnType<typeof useAddPages>;
  favorite: boolean;
  onToggleFavorite: () => void;
  /** "More about this drawing" was just opened: a sheet that rests low can rise to show it. */
  onOpenMore?: () => void;
  /** On a replica or read-only visitor: everything is shown, nothing can be changed. */
  readOnly?: boolean;
  /** Hides the favourite toggle for view-only visitors on the primary (not a replica). */
  hideFavorite?: boolean;
}

/**
 * What is known about a work beside the picture. The essentials come first and are always there:
 * the title, when it was made, the tags and the favourite. Everything else sits behind one
 * disclosure, "More about this drawing", which says in a few words what is inside and is
 * remembered as open or closed on this device. Every field is optional and saves by itself the
 * moment it is left; nothing here has to be filled in.
 */
export function InfoPanel({
  detail,
  currentPageId,
  onSelectPage,
  onStraighten,
  onDelete,
  addPages,
  favorite,
  onToggleFavorite,
  onOpenMore,
  readOnly = false,
  hideFavorite = false,
}: InfoPanelProps) {
  const { profiles } = useProfile();
  const tags = useTags();
  const patch = useArtworkWrite((change: ArtworkPatch) => patchArtwork(detail.id, change));
  const setTags = useArtworkWrite((labels: string[]) => putTags(detail.id, labels));
  const artistId = useId();
  const dateId = useId();
  const [moreOpen, setMoreOpen] = useState(() => readStored(MORE_KEY) === "open");
  const [editingDate, setEditingDate] = useState(false);
  const artist = profiles.find((profile) => profile.id === detail.artist_id);
  const shownPage = currentPageId ?? detail.cover_page_id ?? detail.pages[0]?.id ?? null;
  const age = formatAge(ageAt(artist?.birth_date, detail.created_date));

  const toggleMore = (open: boolean) => {
    setMoreOpen(open);
    writeStored(MORE_KEY, open ? "open" : "closed");
    if (open) onOpenMore?.();
  };

  return (
    // A disabled fieldset switches off every field and button inside it at once; links and the player still work.
    <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-3 px-4 pb-8 sm:px-5">
      <div className="flex items-start gap-1">
        <CommitField
          hideLabel
          className="min-w-0 flex-1"
          label={t("details.title")}
          placeholder={t("details.title.placeholder")}
          maxLength={200}
          value={detail.title ?? ""}
          onCommit={(title) => patch.mutate({ title: title || null })}
          inputClassName="-mx-2 h-12! w-[calc(100%+1rem)]! border-transparent! bg-transparent! px-2! font-display text-title font-bold hover:border-line! focus:border-accent!"
        />
        {hideFavorite ? null : (
          <IconButton
            disabled={readOnly}
            label={favorite ? t("favorite.remove") : t("favorite.add")}
            aria-pressed={favorite}
            className={cn("shrink-0", favorite && "text-accent!")}
            onClick={onToggleFavorite}
          >
            <Heart size={24} fill={favorite ? "currentColor" : "none"} />
          </IconButton>
        )}
      </div>

      <div>
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-ink-muted">
            <span className="font-medium text-ink">{formatPartialDate(detail.created_date)}</span>
            {age ? <span> · {age}</span> : null}
            <span> · {t("viewer.by", { name: artist?.display_name ?? t("viewer.unknownArtist") })}</span>
          </p>
          {readOnly ? null : (
            <Button
              size="sm"
              variant="quiet"
              aria-expanded={editingDate}
              aria-controls={dateId}
              onClick={() => setEditingDate(!editingDate)}
            >
              {editingDate ? t("details.date.done") : t("details.date.change")}
            </Button>
          )}
        </div>
        <div id={dateId} hidden={!editingDate} className="mt-3">
          {editingDate ? (
            <DateEditor
              date={detail.created_date}
              birthDate={artist?.birth_date ?? null}
              onChange={(date) => patch.mutate({ created_date: { precision: date.precision, value: date.value ?? null } })}
            />
          ) : null}
        </div>
      </div>

      <TagInput
        readOnly={readOnly}
        labels={detail.tags.map((tag) => tag.label)}
        known={tags.data ?? []}
        onChange={(labels) => setTags.mutate(labels)}
      />

      <MoreAbout open={moreOpen} onToggle={toggleMore} hints={moreHints(detail)}>
        <StoryPanel detail={detail} readOnly={readOnly} />

        <section aria-label={t("details.heading")} className="flex flex-col gap-4">
          <CommitField
            label={t("details.medium")}
            placeholder={t("details.medium.placeholder")}
            maxLength={100}
            suggestions={MEDIA.map((key) => t(`details.medium.${key}`))}
            value={detail.medium ?? ""}
            onCommit={(medium) => patch.mutate({ medium: medium || null })}
          />

          {detail.origin === "digital" ? null : (
            <CommitField
              label={t("details.location")}
              placeholder={t("details.location.placeholder")}
              maxLength={200}
              value={detail.physical_location ?? ""}
              onCommit={(location) => patch.mutate({ physical_location: location || null })}
            />
          )}

          <Segmented
            label={t("details.state")}
            value={detail.state}
            options={STATES.map((value) => ({ value, label: t(`details.state.${value}`) }))}
            onChange={(state) => patch.mutate({ state })}
          />

          <Segmented
            label={t("details.origin")}
            value={detail.origin}
            options={ORIGINS.map((value) => ({ value, label: t(`details.origin.${value}`) }))}
            onChange={(origin) => patch.mutate({ origin })}
          />

          <div className="flex flex-col gap-1">
            <label htmlFor={artistId} className={labelClass}>
              {t("details.artist")}
            </label>
            <select
              id={artistId}
              value={detail.artist_id}
              onChange={(event) => patch.mutate({ artist_id: event.target.value })}
              className={inputClass}
            >
              {artist ? null : <option value={detail.artist_id}>{t("viewer.unknownArtist")}</option>}
              {profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.display_name}
                </option>
              ))}
            </select>
          </div>
        </section>

        <Comments detail={detail} readOnly={readOnly} />

        <PagesSection
          detail={detail}
          currentPageId={shownPage}
          onSelect={onSelectPage}
          onStraighten={onStraighten}
          addPages={addPages}
          readOnly={readOnly}
        />

        <Attachments detail={detail} readOnly={readOnly} />

        {shownPage && !readOnly ? (
          <div>
            <Button size="sm" icon={<Crop size={16} />} onClick={() => onStraighten(shownPage)}>
              {t("correction.open")}
            </Button>
          </div>
        ) : null}

        {readOnly ? null : (
          <div className="border-t border-line pt-4">
            <Button variant="quiet" icon={<Trash2 size={18} />} className="text-danger!" onClick={onDelete}>
              {t("trash.move")}
            </Button>
            <p className="mt-1 text-small text-ink-muted">{t("trash.moveHint")}</p>
          </div>
        )}
      </MoreAbout>
    </fieldset>
  );
}
