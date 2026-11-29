import { Ellipsis, Tag as TagIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { errorMessage } from "../api/errors";
import { ALL_WORKS, useReadOnly, useTags } from "../api/queries";
import type { Tag } from "../api/types";
import { cn } from "../lib/cn";
import { t } from "../messages";
import { paths } from "../paths";
import { searchFromFilters } from "../studio/filters";
import { Button, IconButton } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Segmented } from "../ui/Field";
import { Spinner } from "../ui/Spinner";
import { TAG_FILL, TagDot } from "./TagDot";
import { sortTags } from "./tagLogic";
import type { TagOrder } from "./tagLogic";
import { TagManageSheet } from "./TagManageSheet";

const ORDERS: readonly TagOrder[] = ["name", "recent", "size"];

/** The order named in the address (`?by=recent`); by name when there is none. */
export function tagOrderFromSearch(params: URLSearchParams): TagOrder {
  const by = params.get("by");
  return ORDERS.find((order) => order === by) ?? "name";
}

/** The wall narrowed to one tag. */
export function wallForTag(label: string): string {
  return `${paths.studio}${searchFromFilters({ ...ALL_WORKS, tags: [label] })}`;
}

/**
 * Every tag as a card: its cover, its colour, its name and how many drawings carry it. A card
 * opens the wall narrowed to that tag. Tags are the family's own way of sorting the wall; what
 * a tag means is theirs to decide.
 */
export function TagsPage() {
  const tags = useTags();
  const readOnly = useReadOnly();
  const [params, setParams] = useSearchParams();
  const order = tagOrderFromSearch(params);
  const [managing, setManaging] = useState<string | null>(null);
  const all = useMemo(() => tags.data ?? [], [tags.data]);
  const sorted = useMemo(() => sortTags(all, order), [all, order]);
  const managed = all.find((tag) => tag.id === managing);

  return (
    <div className="mx-auto max-w-6xl px-3 pt-2 pb-10 sm:px-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-display">{t("tagspage.title")}</h1>
          <p className="mt-1 max-w-[60ch] text-ink-muted">{t("tagspage.hint")}</p>
        </div>
        {all.length > 1 ? (
          <Segmented
            hideLabel
            label={t("tagspage.sort")}
            value={order}
            options={[
              { value: "name", label: t("tagspage.sort.name") },
              { value: "recent", label: t("tagspage.sort.recent") },
              { value: "size", label: t("tagspage.sort.size") },
            ]}
            onChange={(by) => setParams(by === "name" ? {} : { by }, { replace: true })}
            className="w-full sm:w-96"
          />
        ) : null}
      </div>

      {tags.isPending ? (
        <div className="grid min-h-[40dvh] place-items-center">
          <Spinner label={t("common.loading")} className="text-ink-muted" />
        </div>
      ) : tags.isError ? (
        <EmptyState
          title={t("tagspage.loadFailed")}
          body={errorMessage(tags.error)}
          action={
            <Button variant="primary" onClick={() => void tags.refetch()}>
              {t("common.retry")}
            </Button>
          }
        />
      ) : all.length === 0 ? (
        <EmptyState title={t("tagspage.none.title")} body={readOnly ? undefined : t("tagspage.none.body")} />
      ) : (
        <>
          <ul aria-label={t("tagspage.list")} className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {sorted.map((tag) => (
              <TagCard key={tag.id} tag={tag} onManage={readOnly ? undefined : () => setManaging(tag.id)} />
            ))}
          </ul>
          <p className="mt-8">
            <Link
              to={`${paths.studio}${searchFromFilters({ ...ALL_WORKS, untagged: true })}`}
              className="inline-flex h-11 items-center rounded-control font-display font-semibold text-accent"
            >
              {t("tagspage.untagged")}
            </Link>
          </p>
        </>
      )}

      {managed && !readOnly ? <TagManageSheet key={managed.id} tag={managed} tags={all} onClose={() => setManaging(null)} /> : null}
    </div>
  );
}

function TagCard({ tag, onManage }: { tag: Tag; onManage: (() => void) | undefined }) {
  return (
    <li className="relative flex flex-col overflow-hidden rounded-control border-2 border-line bg-paper-raised">
      <Link
        to={wallForTag(tag.label)}
        aria-label={t("tagspage.open", { tag: tag.label, count: tag.artwork_count })}
        className="block -outline-offset-4"
      >
        {/* The colour as the card's top edge, like the spine of a folder. */}
        <span aria-hidden="true" className={cn("block h-2", tag.color ? TAG_FILL[tag.color] : "bg-line")} />
        <span className="block aspect-[4/3] bg-paper-sunk">
          {tag.cover ? (
            <img src={tag.cover.thumbnail_url} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
          ) : (
            <span className="grid size-full place-items-center text-ink-muted">
              <TagIcon size={28} aria-hidden="true" />
            </span>
          )}
        </span>
        <span className={cn("flex items-center gap-2 px-3 pt-2.5", onManage && "pr-12")}>
          <TagDot color={tag.color} />
          <span className="min-w-0 truncate font-display text-lead font-bold">{tag.label}</span>
        </span>
        <span className="block px-3 pb-3 text-small text-ink-muted">{t("tagspage.count", { count: tag.artwork_count })}</span>
      </Link>
      {onManage ? (
        <IconButton label={t("tagspage.manage", { tag: tag.label })} onClick={onManage} className="absolute right-1 bottom-2">
          <Ellipsis size={20} />
        </IconButton>
      ) : null}
    </li>
  );
}
