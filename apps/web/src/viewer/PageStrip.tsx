import { cn } from "../lib/cn";
import { t } from "../messages";
import type { Page } from "../api/types";

export interface PageStripProps {
  pages: readonly Page[];
  current: Page | undefined;
  onChoose: (pageId: string) => void;
}

/** The thumbnails of a work's pages under the drawing. Left out for a work with one page. */
export function PageStrip({ pages, current, onChoose }: PageStripProps) {
  if (pages.length < 2) return null;
  const position = current ? pages.indexOf(current) : -1;
  return (
    <nav aria-label={t("pages.strip")} data-own-arrows="" className="flex items-center gap-2 px-3 pt-2">
      <p aria-live="polite" className="shrink-0 font-display text-small font-semibold text-stage-ink-muted">
        {t("pages.position", { number: position + 1, total: pages.length })}
      </p>
      <ol className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto p-1">
        {pages.map((candidate, at) => (
          <li key={candidate.id} className="shrink-0">
            <button
              type="button"
              aria-label={
                candidate.label
                  ? t("pages.showLabelled", { number: at + 1, label: candidate.label })
                  : t("pages.show", { name: t("pages.number", { number: at + 1 }) })
              }
              aria-current={candidate === current ? "true" : undefined}
              onClick={() => onChoose(candidate.id)}
              className={cn(
                "block size-12 overflow-hidden rounded-sheet bg-stage-raised outline-offset-2 focus-visible:outline-stage-ink",
                candidate === current ? "outline-3 outline-highlight" : "opacity-70 hover:opacity-100",
              )}
            >
              {candidate.thumbnail_url ? (
                <img src={candidate.thumbnail_url} alt="" draggable={false} className="size-full object-cover" />
              ) : null}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
