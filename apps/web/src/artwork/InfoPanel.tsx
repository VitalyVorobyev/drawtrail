import { Crop, Trash2 } from "lucide-react";
import { useId } from "react";

import { useArtworkWrite, useTags } from "../api/queries";
import { patchArtwork, putTags } from "../api/studio";
import type { ArtworkDetail, ArtworkPatch, ArtworkState, Origin } from "../api/types";
import { t } from "../messages";
import { useProfile } from "../profile/ProfileContext";
import { Button } from "../ui/Button";
import { CommitField, Segmented, inputClass, labelClass } from "../ui/Field";
import { Attachments } from "./Attachments";
import { Comments } from "./Comments";
import { DateEditor } from "./DateEditor";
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
  /** On a replica: everything is shown, nothing can be changed. */
  readOnly?: boolean;
}

/**
 * Everything known about a work beside the picture. Every field is optional and saves by itself
 * the moment it is left; nothing here has to be filled in.
 */
export function InfoPanel({ detail, currentPageId, onSelectPage, onStraighten, onDelete, addPages, readOnly = false }: InfoPanelProps) {
  const { profiles } = useProfile();
  const tags = useTags();
  const patch = useArtworkWrite((change: ArtworkPatch) => patchArtwork(detail.id, change));
  const setTags = useArtworkWrite((labels: string[]) => putTags(detail.id, labels));
  const artistId = useId();
  const artist = profiles.find((profile) => profile.id === detail.artist_id);
  const shownPage = currentPageId ?? detail.cover_page_id ?? detail.pages[0]?.id ?? null;

  return (
    // A disabled fieldset switches off every field and button inside it at once; links and the player still work.
    <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-6 p-4 pb-8 sm:p-5">
      <div className="flex flex-col gap-3">
        <CommitField
          hideLabel
          label={t("details.title")}
          placeholder={t("details.title.placeholder")}
          maxLength={200}
          value={detail.title ?? ""}
          onCommit={(title) => patch.mutate({ title: title || null })}
          inputClassName="-mx-2 h-12! w-[calc(100%+1rem)]! border-transparent! bg-transparent! px-2! font-display text-title font-bold hover:border-line! focus:border-accent!"
        />
        <div className="flex flex-wrap gap-2">
          {shownPage && !readOnly ? (
            <Button size="sm" icon={<Crop size={16} />} onClick={() => onStraighten(shownPage)}>
              {t("correction.open")}
            </Button>
          ) : null}
        </div>
      </div>

      <StoryPanel detail={detail} readOnly={readOnly} />

      <section aria-label={t("details.heading")} className="flex flex-col gap-4">
        <DateEditor
          date={detail.created_date}
          birthDate={artist?.birth_date ?? null}
          onChange={(date) => patch.mutate({ created_date: { precision: date.precision, value: date.value ?? null } })}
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

        <TagInput
          readOnly={readOnly}
          labels={detail.tags.map((tag) => tag.label)}
          known={tags.data ?? []}
          onChange={(labels) => setTags.mutate(labels)}
        />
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

      {readOnly ? null : (
        <div className="border-t border-line pt-4">
          <Button variant="quiet" icon={<Trash2 size={18} />} className="text-danger!" onClick={onDelete}>
            {t("trash.move")}
          </Button>
          <p className="mt-1 text-small text-ink-muted">{t("trash.moveHint")}</p>
        </div>
      )}
    </fieldset>
  );
}
