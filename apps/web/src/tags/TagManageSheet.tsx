import { useQueryClient } from "@tanstack/react-query";
import { Check, GitMerge, ImageOff, Trash2 } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { errorMessage } from "../api/errors";
import { ALL_WORKS, refreshAfterTagChange, useWall } from "../api/queries";
import { deleteTag, mergeTag, patchTag } from "../api/studio";
import type { Tag, TagColor, TagPatch } from "../api/types";
import { cn } from "../lib/cn";
import type { MessageKey } from "../messages";
import { t } from "../messages";
import { Button } from "../ui/Button";
import { inputClass, labelClass } from "../ui/Field";
import { Sheet } from "../ui/Sheet";
import { Spinner } from "../ui/Spinner";
import { showToast } from "../ui/toast";
import { TAG_FILL } from "./TagDot";
import { MAX_TAG_CHARS, TAG_COLORS, cleanTagLabel, sortTags, tagKey } from "./tagLogic";

const COLOR_NAMES: Record<TagColor, MessageKey> = {
  red: "tagmanage.color.red",
  orange: "tagmanage.color.orange",
  yellow: "tagmanage.color.yellow",
  green: "tagmanage.color.green",
  teal: "tagmanage.color.teal",
  blue: "tagmanage.color.blue",
  violet: "tagmanage.color.violet",
  pink: "tagmanage.color.pink",
};

type View = "main" | "cover" | "merge" | "delete";

export interface TagManageSheetProps {
  tag: Tag;
  /** Every tag, for "merge into". */
  tags: readonly Tag[];
  onClose: () => void;
}

/**
 * Everything that can be done to a tag itself: rename it, give it a colour and a cover, pour
 * it into another tag, delete it. Renaming, colour and cover save at once; merging and deleting
 * cannot be taken back, so each asks first and says what happens to the drawings.
 */
export function TagManageSheet({ tag, tags, onClose }: TagManageSheetProps) {
  const client = useQueryClient();
  const [view, setView] = useState<View>("main");
  const [name, setName] = useState(tag.label);
  const [nameError, setNameError] = useState<string | null>(null);
  const [into, setInto] = useState("");
  const [busy, setBusy] = useState(false);
  const nameId = useId();
  const intoId = useId();
  const others = useMemo(
    () =>
      sortTags(
        tags.filter((other) => other.id !== tag.id),
        "name",
      ),
    [tags, tag.id],
  );
  const target = others.find((other) => other.id === into);
  const cleanName = cleanTagLabel(name);
  const renamable = cleanName !== "" && cleanName !== tag.label;

  /** Runs a change, refreshes what shows tags, and says so when it failed. Resolves to whether it went through. */
  const run = async (change: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await change();
      await refreshAfterTagChange(client);
      return true;
    } catch (error) {
      showToast({ tone: "danger", message: errorMessage(error) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = (patch: TagPatch) => run(() => patchTag(tag.id, patch));

  const rename = async () => {
    if (!renamable) return;
    // Told here, beside the field, before the server has to refuse it.
    if (others.some((other) => tagKey(other.label) === tagKey(cleanName))) {
      setNameError(t("error.tag_exists"));
      return;
    }
    setNameError(null);
    if (await save({ label: cleanName })) {
      setName(cleanName);
      showToast({ tone: "ok", message: t("tagmanage.renamed", { tag: cleanName }) });
    }
  };

  const merge = async () => {
    if (!target) return;
    if (await run(() => mergeTag(tag.id, target.id))) {
      showToast({ tone: "ok", message: t("tagmanage.merged", { from: tag.label, into: target.label }) });
      onClose();
    }
  };

  const remove = async () => {
    if (await run(() => deleteTag(tag.id))) {
      showToast({ tone: "ok", message: t("tagmanage.deleted", { tag: tag.label }) });
      onClose();
    }
  };

  const back = (
    <Button variant="quiet" disabled={busy} onClick={() => setView("main")}>
      {t("common.cancel")}
    </Button>
  );

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={
        view === "delete"
          ? t("tagmanage.delete.title", { tag: tag.label })
          : view === "merge"
            ? t("tagmanage.merge.title", { from: tag.label, into: target?.label ?? "" })
            : view === "cover"
              ? t("tagmanage.cover.choose")
              : t("tagmanage.title", { tag: tag.label })
      }
      description={
        view === "delete"
          ? t("tagmanage.delete.warning", { count: tag.artwork_count })
          : view === "merge"
            ? t("tagmanage.merge.warning", { from: tag.label, into: target?.label ?? "" })
            : view === "cover"
              ? t("tagmanage.cover.hint")
              : undefined
      }
      footer={
        view === "delete" ? (
          <>
            {back}
            <Button variant="primary" className="bg-danger! hover:bg-danger!" disabled={busy} onClick={() => void remove()}>
              {t("tagmanage.delete.confirm")}
            </Button>
          </>
        ) : view === "merge" ? (
          <>
            {back}
            <Button variant="primary" disabled={busy} onClick={() => void merge()}>
              {t("tagmanage.merge.confirm")}
            </Button>
          </>
        ) : view === "cover" ? (
          back
        ) : undefined
      }
    >
      {view === "cover" ? (
        <CoverPicker
          tag={tag}
          busy={busy}
          onPick={(artworkId) => {
            void save({ cover_artwork_id: artworkId }).then((saved) => {
              if (saved) setView("main");
            });
          }}
        />
      ) : view === "main" ? (
        <div className="flex flex-col gap-6">
          <form
            className="flex flex-col gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              void rename();
            }}
          >
            <label htmlFor={nameId} className={labelClass}>
              {t("tagmanage.name")}
            </label>
            <div className="flex gap-2">
              <input
                id={nameId}
                value={name}
                maxLength={MAX_TAG_CHARS}
                autoComplete="off"
                autoCapitalize="none"
                enterKeyHint="done"
                aria-invalid={nameError !== null}
                onChange={(event) => {
                  setName(event.target.value);
                  setNameError(null);
                }}
                className={inputClass}
              />
              <Button type="submit" disabled={!renamable || busy}>
                {t("tagmanage.rename")}
              </Button>
            </div>
            {nameError ? (
              <p role="alert" className="text-small text-danger">
                {nameError}
              </p>
            ) : null}
          </form>

          <fieldset disabled={busy} className="min-w-0">
            <legend className={cn(labelClass, "mb-2")}>{t("tagmanage.color")}</legend>
            <div className="flex flex-wrap gap-2">
              <Swatch
                name={nameId}
                label={t("tagmanage.color.none")}
                checked={tag.color === null}
                onChoose={() => void save({ color: null })}
              />
              {TAG_COLORS.map((color) => (
                <Swatch
                  key={color}
                  name={nameId}
                  label={t(COLOR_NAMES[color])}
                  color={color}
                  checked={tag.color === color}
                  onChoose={() => void save({ color })}
                />
              ))}
            </div>
          </fieldset>

          <section className="flex flex-col gap-2">
            <h3 className={labelClass}>{t("tagmanage.cover")}</h3>
            <div className="flex items-center gap-3">
              <div className="grid size-20 shrink-0 place-items-center overflow-hidden rounded-sheet bg-paper-sunk text-ink-muted">
                {tag.cover ? (
                  <img src={tag.cover.thumbnail_url} alt="" className="size-full object-cover" />
                ) : (
                  <ImageOff size={22} aria-hidden="true" />
                )}
              </div>
              <div className="flex min-w-0 flex-col items-start gap-2">
                <p className="text-small text-ink-muted">
                  {tag.cover_artwork_id ? t("tagmanage.cover.chosen") : t("tagmanage.cover.auto")}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy || tag.artwork_count === 0} onClick={() => setView("cover")}>
                    {t("tagmanage.cover.choose")}
                  </Button>
                  {tag.cover_artwork_id ? (
                    <Button size="sm" variant="quiet" disabled={busy} onClick={() => void save({ cover_artwork_id: null })}>
                      {t("tagmanage.cover.reset")}
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          </section>

          {others.length > 0 ? (
            <section className="flex flex-col gap-2">
              <label htmlFor={intoId} className={labelClass}>
                {t("tagmanage.merge")}
              </label>
              <p className="text-small text-ink-muted">{t("tagmanage.merge.hint", { tag: tag.label })}</p>
              <div className="flex gap-2">
                <select id={intoId} value={into} onChange={(event) => setInto(event.target.value)} className={inputClass}>
                  <option value="">{t("tagmanage.merge.choose")}</option>
                  {others.map((other) => (
                    <option key={other.id} value={other.id}>
                      {t("filters.tag.option", { tag: other.label, count: other.artwork_count })}
                    </option>
                  ))}
                </select>
                <Button icon={<GitMerge size={18} />} disabled={!target || busy} onClick={() => setView("merge")}>
                  {t("tagmanage.merge.start")}
                </Button>
              </div>
            </section>
          ) : null}

          <section className="flex flex-col items-start gap-2 border-t border-line pt-4">
            <Button icon={<Trash2 size={18} />} className="text-danger!" disabled={busy} onClick={() => setView("delete")}>
              {t("tagmanage.delete")}
            </Button>
            <p className="text-small text-ink-muted">{t("tagmanage.delete.hint")}</p>
          </section>
        </div>
      ) : null}
    </Sheet>
  );
}

interface SwatchProps {
  /** Groups the radio buttons. */
  name: string;
  label: string;
  color?: TagColor;
  checked: boolean;
  onChoose: () => void;
}

/** One colour of the palette as a radio button; without `color`, the choice of none. */
function Swatch({ name, label, color, checked, onChoose }: SwatchProps) {
  return (
    <label
      title={label}
      className={cn(
        "grid size-11 cursor-pointer place-items-center rounded-pill border-2",
        "has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
        checked ? "border-ink" : "border-transparent hover:border-line",
      )}
    >
      <input type="radio" name={`${name}-color`} checked={checked} onChange={onChoose} className="sr-only" />
      <span className="sr-only">{label}</span>
      <span
        aria-hidden="true"
        className={cn("grid size-8 place-items-center rounded-pill", color ? TAG_FILL[color] : "border-2 border-dashed border-ink-muted")}
      >
        {checked ? <Check size={16} strokeWidth={3} className={color ? "text-paper-raised" : "text-ink"} /> : null}
      </span>
    </label>
  );
}

/** The works that carry the tag, to choose the one that stands for it. */
function CoverPicker({ tag, busy, onPick }: { tag: Tag; busy: boolean; onPick: (artworkId: string) => void }) {
  const filters = useMemo(() => ({ ...ALL_WORKS, tags: [tag.label] }), [tag.label]);
  const wall = useWall(filters);
  const works = wall.data?.pages.flatMap((page) => page.items) ?? [];

  if (wall.isPending) {
    return (
      <div className="flex justify-center py-8">
        <Spinner label={t("common.loading")} className="text-ink-muted" />
      </div>
    );
  }
  if (works.length === 0) return <p className="py-4 text-ink-muted">{t("tagmanage.cover.none")}</p>;
  return (
    <>
      <ul aria-label={t("tagmanage.cover.list")} className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {works.map((work) => {
          const current = tag.cover?.artwork_id === work.id;
          return (
            <li key={work.id}>
              <button
                type="button"
                disabled={busy}
                aria-pressed={current}
                aria-label={t("tagmanage.cover.pick", { title: work.title ?? t("wall.tile.untitled") })}
                onClick={() => onPick(work.id)}
                className={cn(
                  "relative block aspect-square w-full overflow-hidden rounded-sheet bg-paper-sunk -outline-offset-3 hover:outline-3 hover:outline-accent",
                  current && "outline-3 outline-accent",
                )}
              >
                {work.cover ? (
                  <img src={work.cover.thumbnail_url} alt="" loading="lazy" className="size-full object-cover" />
                ) : (
                  <span className="grid size-full place-items-center text-ink-muted">
                    <ImageOff size={22} aria-hidden="true" />
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {wall.hasNextPage ? (
        <div className="flex justify-center pt-4">
          <Button disabled={wall.isFetchingNextPage} onClick={() => void wall.fetchNextPage()}>
            {t("trash.more")}
          </Button>
        </div>
      ) : null}
    </>
  );
}
