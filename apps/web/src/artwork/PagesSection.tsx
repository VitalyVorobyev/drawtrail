import { ArrowDown, ArrowUp, Crop, GripVertical, ImagePlus, Star, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";

import { errorMessage } from "../api/errors";
import { useArtworkWrite } from "../api/queries";
import { deletePage, patchArtwork, patchPage, reorderPages } from "../api/studio";
import type { ArtworkDetail } from "../api/types";
import { cn } from "../lib/cn";
import { dropIndex, moveItem, sameOrder } from "../lib/reorder";
import { t } from "../messages";
import { useOutbox } from "../outbox/OutboxContext";
import { useProfile } from "../profile/ProfileContext";
import { IMPORT_ACCEPT } from "../studio/import/files";
import { IconButton } from "../ui/Button";
import { CommitField } from "../ui/Field";
import { FilePick } from "../ui/FilePick";
import { Spinner } from "../ui/Spinner";
import { showToast } from "../ui/toast";

/**
 * Adds files as pages at the end of a work, through the outbox: kept on the device, sent one after
 * another so they keep their order, and tried again by themselves if the studio does not answer.
 */
export function useAddPages(artworkId: string) {
  const { engine, state } = useOutbox();
  const { acting } = useProfile();
  const [batch, setBatch] = useState<readonly string[]>([]);

  const items = state.items.filter((item) => batch.includes(item.id));
  const done = items.filter((item) => item.status === "done").length;
  const held = items.filter((item) => item.status === "queued" && (item.error !== null || state.paused)).length;

  // When the batch has landed (or been refused, or removed by hand), say how it went once and let the next one start.
  useEffect(() => {
    if (batch.length === 0) return;
    return engine.subscribe(() => {
      const mine = engine.getSnapshot().items.filter((item) => batch.includes(item.id));
      if (!mine.every((item) => item.status === "done" || item.status === "failed")) return;
      const landed = mine.filter((item) => item.status === "done").length;
      const firstFailure = mine.find((item) => item.status === "failed");
      if (firstFailure) {
        showToast({
          tone: "danger",
          message: `${t("pages.addFailed", { done: landed, total: batch.length })} ${errorMessage(firstFailure.error)}`,
        });
      } else {
        showToast({ tone: "ok", message: t("pages.added", { done: landed }) });
      }
      setBatch([]);
    });
  }, [engine, batch]);

  const add = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) return;
      const { ids } = engine.enqueue(
        files,
        { kind: "page", artworkId, workItemId: null, label: null },
        { source: "pages", actingId: acting.id },
      );
      setBatch((current) => [...current, ...ids]);
    },
    [engine, artworkId, acting.id],
  );

  const progress = batch.length > 0 ? { done, total: batch.length, held } : null;
  return { add, progress };
}

export interface PagesSectionProps {
  detail: ArtworkDetail;
  /** The page on the stage. */
  currentPageId: string | null;
  onSelect: (pageId: string) => void;
  onStraighten: (pageId: string) => void;
  addPages: ReturnType<typeof useAddPages>;
  readOnly?: boolean;
}

/** The pages of a work: add, put in order, name, pick the cover, straighten, remove. */
export function PagesSection({ detail, currentPageId, onSelect, onStraighten, addPages, readOnly = false }: PagesSectionProps) {
  const headingId = useId();
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const order = useArtworkWrite((ids: string[]) => reorderPages(detail.id, ids));
  const label = useArtworkWrite(({ pageId, text }: { pageId: string; text: string }) => patchPage(pageId, { label: text || null }));
  const cover = useArtworkWrite((pageId: string) => patchArtwork(detail.id, { cover_page_id: pageId }));
  const remove = useArtworkWrite(deletePage);

  // Show the new order at once; the server's answer replaces it.
  const pending = order.isPending ? order.variables : null;
  const pages = pending
    ? pending.map((id) => detail.pages.find((page) => page.id === id)).filter((page) => page !== undefined)
    : detail.pages;
  const ids = pages.map((page) => page.id);
  const coverId = detail.cover_page_id ?? detail.pages[0]?.id ?? null;

  const move = (from: number, to: number) => {
    const next = moveItem(ids, from, to);
    if (!sameOrder(next, ids)) order.mutate(next);
  };

  return (
    <section aria-labelledby={headingId}>
      <div className="flex items-center gap-2">
        <h2 id={headingId} className="flex-1 text-lead">
          {t("pages.title")}
        </h2>
        {addPages.progress ? (
          <span role="status" className="flex items-center gap-2 text-small text-ink-muted">
            {addPages.progress.held > 0 ? (
              t("pages.held", { held: addPages.progress.held })
            ) : (
              <>
                <Spinner /> {t("pages.adding", addPages.progress)}
              </>
            )}
          </span>
        ) : null}
        {readOnly || (addPages.progress && addPages.progress.held === 0) ? null : (
          <FilePick
            size="sm"
            multiple
            accept={IMPORT_ACCEPT}
            icon={<ImagePlus size={16} />}
            label={t("pages.add")}
            onFiles={(files) => addPages.add(files)}
          />
        )}
      </div>
      {readOnly ? null : <p className="text-small text-ink-muted">{pages.length > 1 ? t("pages.hintMany") : t("pages.hintOne")}</p>}

      <ol className="mt-3 flex flex-col gap-2">
        {pages.map((page, index) => {
          const name = t("pages.number", { number: index + 1 });
          const isCover = page.id === coverId;
          return (
            <li
              key={page.id}
              draggable={pages.length > 1 && !readOnly}
              onDragStart={(event) => {
                setDragged(page.id);
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", page.id);
              }}
              onDragOver={(event) => {
                if (!dragged) return;
                event.preventDefault();
                setOver(page.id);
              }}
              onDragEnd={() => {
                setDragged(null);
                setOver(null);
              }}
              onDrop={(event) => {
                if (!dragged) return;
                event.preventDefault();
                event.stopPropagation();
                const from = ids.indexOf(dragged);
                move(from, dropIndex(from, index, ids.length));
                setDragged(null);
                setOver(null);
              }}
              className={cn(
                "flex items-center gap-2 rounded-control border-2 bg-paper p-1.5",
                page.id === currentPageId ? "border-accent" : "border-line",
                over === page.id && dragged !== page.id && "border-dashed border-accent bg-accent-soft",
                dragged === page.id && "opacity-50",
              )}
            >
              {pages.length > 1 ? (
                <GripVertical aria-hidden="true" size={18} className="hidden shrink-0 cursor-grab text-ink-muted lg:block" />
              ) : null}
              <button
                type="button"
                aria-label={t("pages.show", { name })}
                aria-current={page.id === currentPageId ? "true" : undefined}
                onClick={() => onSelect(page.id)}
                className="relative size-14 shrink-0 overflow-hidden rounded-sheet bg-paper-sunk"
              >
                {page.thumbnail_url ? <img src={page.thumbnail_url} alt="" draggable={false} className="size-full object-cover" /> : null}
                <span className="absolute bottom-0 left-0 rounded-tr-sheet bg-stage px-1 text-small font-semibold text-stage-ink">
                  {index + 1}
                </span>
              </button>
              {/* The label gets the row's width; the actions sit under it, so neither is squeezed on a phone. */}
              <div className="flex min-w-0 flex-1 flex-col">
                <CommitField
                  hideLabel
                  label={t("pages.label", { name })}
                  placeholder={isCover && pages.length > 1 ? t("pages.labelPlaceholderCover") : t("pages.labelPlaceholder")}
                  maxLength={100}
                  value={page.label ?? ""}
                  onCommit={(text) => label.mutate({ pageId: page.id, text })}
                  inputClassName="h-9! pointer-coarse:h-11! border-transparent! bg-transparent! px-2! hover:border-line! focus:border-accent!"
                />
                <div className="flex items-center">
                  {pages.length > 1 ? (
                    <>
                      <IconButton
                        label={t("pages.moveEarlier", { name })}
                        className="size-9! pointer-coarse:size-11!"
                        disabled={index === 0}
                        onClick={() => move(index, index - 1)}
                      >
                        <ArrowUp size={16} />
                      </IconButton>
                      <IconButton
                        label={t("pages.moveLater", { name })}
                        className="size-9! pointer-coarse:size-11!"
                        disabled={index === pages.length - 1}
                        onClick={() => move(index, index + 1)}
                      >
                        <ArrowDown size={16} />
                      </IconButton>
                      <IconButton
                        label={isCover ? t("pages.isCover", { name }) : t("pages.makeCover", { name })}
                        aria-pressed={isCover}
                        className={cn("size-9! pointer-coarse:size-11!", isCover && "text-accent!")}
                        onClick={() => !isCover && cover.mutate(page.id)}
                      >
                        <Star size={16} fill={isCover ? "currentColor" : "none"} />
                      </IconButton>
                    </>
                  ) : null}
                  <IconButton
                    label={t("pages.straighten", { name })}
                    className="size-9! pointer-coarse:size-11!"
                    onClick={() => onStraighten(page.id)}
                  >
                    <Crop size={16} />
                  </IconButton>
                  {pages.length > 1 ? (
                    <IconButton
                      label={t("pages.delete", { name })}
                      className="size-9! pointer-coarse:size-11!"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(page.id)}
                    >
                      <Trash2 size={16} />
                    </IconButton>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
