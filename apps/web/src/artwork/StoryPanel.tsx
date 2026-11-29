import { useQueryClient } from "@tanstack/react-query";
import { Mic, PenLine, Square, Trash2, Upload } from "lucide-react";
import { useId, useState } from "react";

import { errorMessage } from "../api/errors";
import { queryKeys } from "../api/queries";
import { putStory } from "../api/studio";
import type { ArtworkDetail, Profile } from "../api/types";
import { uploadAttachment } from "../api/upload";
import { t } from "../messages";
import { useProfile } from "../profile/ProfileContext";
import { Button } from "../ui/Button";
import { FilePick } from "../ui/FilePick";
import { Spinner } from "../ui/Spinner";
import { showToast } from "../ui/toast";
import { canRecord, formatSeconds, recordingSupport, useRecorder } from "./recorder";
import type { RecordingSupport } from "./recorder";

export const MAX_STORY_CHARS = 20_000;

/**
 * Who may write the story of a work. The API takes a story from any profile and records the
 * author; the rule is the app's (PRODUCT: "his work, his voice"): the artist writes it, and a
 * grown-up may write it down for them, which the page then says. Other children read it.
 */
export function storyRole(acting: Profile, artistId: string): "artist" | "scribe" | "reader" {
  if (acting.id === artistId) return "artist";
  return acting.kind === "adult" ? "scribe" : "reader";
}

export interface StoryPanelProps {
  detail: ArtworkDetail;
  /** For tests: what this browser can do. */
  support?: RecordingSupport;
  /** On a replica: read and listen only. */
  readOnly?: boolean;
}

/** The story of a work in the artist's voice: words, a recording, or both. */
export function StoryPanel({ detail, support = recordingSupport(), readOnly = false }: StoryPanelProps) {
  const client = useQueryClient();
  const { acting, profiles } = useProfile();
  const story = detail.story;
  const role = storyRole(acting, detail.artist_id);
  const artist = profiles.find((profile) => profile.id === detail.artist_id);
  const artistName = artist?.display_name ?? t("viewer.unknownArtist");
  const author = story && story.author_id !== detail.artist_id ? profiles.find((profile) => profile.id === story.author_id) : undefined;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"text" | "audio" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const textId = useId();
  const headingId = useId();

  const save = async (work: () => Promise<unknown>, kind: "text" | "audio") => {
    setBusy(kind);
    setProblem(null);
    try {
      await work();
      await client.invalidateQueries({ queryKey: queryKeys.artwork(detail.id) });
      return true;
    } catch (error) {
      setProblem(errorMessage(error));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const saveAudio = (file: File) =>
    void save(async () => {
      const asset = await uploadAttachment(detail.id, "audio", file);
      await putStory(detail.id, { text: story?.text ?? null, audio_asset_id: asset.id });
    }, "audio");

  const recorder = useRecorder(saveAudio);
  const recording = recorder.status === "recording" || recorder.status === "starting";
  const live = canRecord(support);

  const saveText = async () => {
    const text = draft.trim();
    if (!text && !story?.audio) {
      // The API keeps a story once it exists; an empty one with no recording has nothing to save.
      if (story?.text) setProblem(t("story.cannotClear"));
      else setEditing(false);
      return;
    }
    const ok = await save(() => putStory(detail.id, { text: text || null, audio_asset_id: story?.audio?.id ?? null }), "text");
    if (ok) setEditing(false);
  };

  const removeAudio = () => {
    if (!story?.text) return;
    void save(() => putStory(detail.id, { text: story.text, audio_asset_id: null }), "audio").then((ok) => {
      if (ok) showToast({ message: t("story.audio.removed") });
    });
  };

  const canEdit = role !== "reader" && !readOnly;

  return (
    <section aria-labelledby={headingId} className="relative rounded-control bg-accent-soft/60 p-4 pl-5">
      <span aria-hidden="true" className="absolute inset-y-3 left-0 w-1.5 rounded-pill bg-highlight" />
      <h2 id={headingId} className="text-lead">
        {t("story.title")}
      </h2>
      <p className="text-small text-ink-muted">
        {author ? t("story.writtenDownBy", { artist: artistName, name: author.display_name }) : t("story.byline", { artist: artistName })}
      </p>

      {editing ? (
        <div className="mt-3 flex flex-col gap-2">
          {role === "scribe" ? (
            <p className="text-small text-ink">{t("story.scribeNote", { artist: artistName, name: acting.display_name })}</p>
          ) : null}
          <label htmlFor={textId} className="sr-only">
            {t("story.text")}
          </label>
          <textarea
            id={textId}
            autoFocus
            rows={6}
            maxLength={MAX_STORY_CHARS}
            value={draft}
            placeholder={t("story.placeholder")}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setEditing(false);
              }
            }}
            className="w-full rounded-control border-2 border-line bg-paper p-3 text-lead text-ink placeholder:text-ink-muted/80 focus:border-accent"
          />
          <div className="flex justify-end gap-2">
            <Button variant="quiet" onClick={() => setEditing(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" disabled={busy !== null} onClick={() => void saveText()}>
              {t("common.save")}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {story?.text ? (
            <p className="mt-3 text-lead whitespace-pre-wrap text-ink">{story.text}</p>
          ) : !story?.audio ? (
            <p className="mt-3 text-ink-muted">{canEdit ? t("story.empty") : t("story.emptyReader", { artist: artistName })}</p>
          ) : null}

          {story?.audio ? (
            <div className="mt-3">
              <audio controls preload="metadata" src={story.audio.original_url} aria-label={t("story.audio.label")} className="w-full" />
            </div>
          ) : null}

          {recording ? (
            <div role="status" className="mt-3 flex items-center gap-3 rounded-control bg-paper-raised p-2 pl-4">
              <span aria-hidden="true" className="size-3 animate-pulse rounded-pill bg-danger" />
              <span className="flex-1 font-display font-semibold tabular-nums">
                {t("story.audio.recording", { time: formatSeconds(recorder.seconds) })}
              </span>
              <Button variant="quiet" size="sm" onClick={recorder.cancel}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon={<Square size={16} />}
                disabled={recorder.status !== "recording"}
                onClick={recorder.stop}
              >
                {t("story.audio.stop")}
              </Button>
            </div>
          ) : busy === "audio" ? (
            <p role="status" className="mt-3 flex items-center gap-2 text-ink-muted">
              <Spinner /> {t("story.audio.saving")}
            </p>
          ) : canEdit ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                icon={<PenLine size={16} />}
                onClick={() => {
                  setDraft(story?.text ?? "");
                  setProblem(null);
                  setEditing(true);
                }}
              >
                {story?.text ? t("story.edit") : t("story.write")}
              </Button>
              {live ? (
                <Button size="sm" icon={<Mic size={16} />} onClick={recorder.start}>
                  {story?.audio ? t("story.audio.again") : t("story.audio.record")}
                </Button>
              ) : (
                <FilePick
                  size="sm"
                  accept="audio/*"
                  capture
                  icon={<Upload size={16} />}
                  label={story?.audio ? t("story.audio.replaceFile") : t("story.audio.addFile")}
                  onFiles={([file]) => file && saveAudio(file)}
                />
              )}
              {story?.audio && story.text ? (
                <Button size="sm" variant="quiet" icon={<Trash2 size={16} />} onClick={removeAudio}>
                  {t("story.audio.remove")}
                </Button>
              ) : null}
            </div>
          ) : null}

          {canEdit && !live && !recording ? <p className="mt-2 text-small text-ink-muted">{t("story.audio.fallbackHint")}</p> : null}
          {recorder.status === "denied" ? <p className="mt-2 text-small text-danger">{t("story.audio.denied")}</p> : null}
          {recorder.status === "failed" ? <p className="mt-2 text-small text-danger">{t("story.audio.failed")}</p> : null}
          {story && story.revision > 1 ? (
            <p className="mt-2 text-small text-ink-muted">{t("story.revisions", { count: story.revision - 1 })}</p>
          ) : null}
        </>
      )}

      {problem ? (
        <p role="alert" className="mt-2 text-danger">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
