import { useQueryClient } from "@tanstack/react-query";
import { Check, Minus, Plus } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { errorMessage } from "../api/errors";
import { refreshAfterTagChange, useTags } from "../api/queries";
import { bulkTags } from "../api/studio";
import type { ArtworkSummary, Tag } from "../api/types";
import { cn } from "../lib/cn";
import { t } from "../messages";
import { Button } from "../ui/Button";
import { inputClass } from "../ui/Field";
import { Sheet } from "../ui/Sheet";
import { Spinner } from "../ui/Spinner";
import { showToast } from "../ui/toast";
import { TagDot } from "./TagDot";
import { BULK_CHUNK, MAX_TAG_CHARS, chunks, cleanTagLabel, nextTagState, tagChanges, tagKey, tagStates } from "./tagLogic";
import type { TagState } from "./tagLogic";

/** Most labels one bulk request may add, and most it may remove (the server's limit). */
const LABELS_PER_REQUEST = 20;

export interface TagSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The selected works, each once. */
  works: readonly ArtworkSummary[];
  /** Called after the change went through. */
  onApplied?: (() => void) | undefined;
}

/**
 * Tags for many works at once. Every tag of the library is a three-way toggle that starts where
 * the selection is: on all of them, on some, on none. Nothing is sent until "Apply", and only
 * what was changed is sent: a tag left at "some" stays exactly where it was.
 */
export function TagSheet({ open, onOpenChange, works, onApplied }: TagSheetProps) {
  // Mounted per opening, so each time starts from the selection as it is now.
  return open ? <OpenTagSheet onOpenChange={onOpenChange} works={works} onApplied={onApplied} /> : null;
}

function OpenTagSheet({ onOpenChange, works, onApplied }: Omit<TagSheetProps, "open">) {
  const client = useQueryClient();
  const tags = useTags();
  const inputId = useId();
  const [typed, setTyped] = useState("");
  const [chosen, setChosen] = useState<ReadonlyMap<string, TagState>>(new Map());
  const [fresh, setFresh] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);

  const known = useMemo(() => tags.data ?? [], [tags.data]);
  const original = useMemo(() => tagStates(works, known), [works, known]);
  const stateOf = (tag: Tag): TagState => chosen.get(tag.id) ?? original.get(tag.id) ?? "none";
  const changes = tagChanges(original, chosen);
  const changed = changes.add.length + changes.remove.length + fresh.length > 0;

  const query = tagKey(typed);
  // Most used first: the tags the family reaches for are at the top.
  const listed = useMemo(
    () =>
      [...known]
        .filter((tag) => query === "" || tagKey(tag.label).includes(query))
        .sort((a, b) => b.artwork_count - a.artwork_count || a.label.localeCompare(b.label)),
    [known, query],
  );
  const exact = known.find((tag) => tagKey(tag.label) === query);
  const isFresh = fresh.some((label) => tagKey(label) === query);
  const canCreate = query !== "" && !exact && !isFresh;

  const toggle = (tag: Tag) => {
    const before = original.get(tag.id) ?? "none";
    setChosen(new Map(chosen).set(tag.id, nextTagState(before, stateOf(tag))));
  };

  const submitTyped = () => {
    if (query === "") return;
    if (exact) setChosen(new Map(chosen).set(exact.id, "all"));
    else if (!isFresh) setFresh([...fresh, cleanTagLabel(typed)]);
    setTyped("");
  };

  const apply = async () => {
    const labelOf = (id: string) => known.find((tag) => tag.id === id)?.label;
    const add = chunks([...fresh, ...changes.add.map(labelOf).filter((label) => label !== undefined)], LABELS_PER_REQUEST);
    const remove = chunks(
      changes.remove.map(labelOf).filter((label) => label !== undefined),
      LABELS_PER_REQUEST,
    );
    setBusy(true);
    try {
      let tagged = 0;
      for (const ids of chunks(
        works.map((work) => work.id),
        BULK_CHUNK,
      )) {
        for (let part = 0; part < Math.max(add.length, remove.length); part += 1) {
          const result = await bulkTags({ artwork_ids: ids, add: add[part] ?? [], remove: remove[part] ?? [] });
          if (part === 0) tagged += result.tagged.length;
        }
      }
      await refreshAfterTagChange(client);
      showToast({ tone: "ok", message: t("tagsheet.applied", { count: tagged }) });
      onApplied?.();
      onOpenChange(false);
    } catch (error) {
      // Some of it may have gone through: show what is true now.
      void refreshAfterTagChange(client);
      showToast({ tone: "danger", message: errorMessage(error) });
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      title={t("tagsheet.title")}
      description={t("select.count", { count: works.length })}
      footer={
        <>
          <Button variant="quiet" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={!changed || busy} onClick={() => void apply()}>
            {busy ? <Spinner label={t("common.loading")} /> : null}
            {t("tagsheet.apply")}
          </Button>
        </>
      }
    >
      <label htmlFor={inputId} className="sr-only">
        {t("tagsheet.search")}
      </label>
      <input
        id={inputId}
        value={typed}
        maxLength={MAX_TAG_CHARS}
        autoComplete="off"
        autoCapitalize="none"
        enterKeyHint="done"
        placeholder={t("tagsheet.search")}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            submitTyped();
          }
        }}
        className={inputClass}
      />

      <ul aria-label={t("tagsheet.list")} className="mt-3 flex flex-col gap-1">
        {canCreate ? (
          <li>
            <button
              type="button"
              onClick={submitTyped}
              className="flex min-h-11 w-full items-center gap-3 rounded-control border-2 border-dashed border-line px-3 text-left font-display font-semibold text-ink hover:border-accent"
            >
              <Plus size={18} aria-hidden="true" className="shrink-0 text-accent" />
              <span className="min-w-0 break-words">{t("tagsheet.create", { tag: cleanTagLabel(typed) })}</span>
            </button>
          </li>
        ) : null}
        {fresh.map((label) => (
          <li key={`new:${label}`}>
            <ToggleRow
              label={label}
              state="all"
              note={t("tagsheet.new")}
              color={null}
              onToggle={() => setFresh(fresh.filter((other) => other !== label))}
            />
          </li>
        ))}
        {listed.map((tag) => {
          const state = stateOf(tag);
          return (
            <li key={tag.id}>
              <ToggleRow
                label={tag.label}
                state={state}
                note={state === "some" ? t("tagsheet.some") : null}
                color={tag.color}
                onToggle={() => toggle(tag)}
              />
            </li>
          );
        })}
      </ul>
      {tags.isPending ? (
        <div className="flex justify-center py-6">
          <Spinner label={t("common.loading")} className="text-ink-muted" />
        </div>
      ) : known.length === 0 && fresh.length === 0 && !canCreate ? (
        <p className="py-4 text-ink-muted">{t("tagsheet.empty")}</p>
      ) : null}
    </Sheet>
  );
}

interface ToggleRowProps {
  label: string;
  state: TagState;
  /** A quiet word after the label: "on some", "new". */
  note: string | null;
  color: Tag["color"];
  onToggle: () => void;
}

/** One tag as a checkbox with a third, "mixed" position. */
function ToggleRow({ label, state, note, color, onToggle }: ToggleRowProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={state === "all" ? true : state === "some" ? "mixed" : false}
      onClick={onToggle}
      className="flex min-h-11 w-full items-center gap-3 rounded-control px-3 text-left hover:bg-paper-sunk"
    >
      <span
        aria-hidden="true"
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-[0.4rem] border-2",
          state === "none" ? "border-ink-muted" : "border-accent bg-accent text-accent-ink",
        )}
      >
        {state === "all" ? <Check size={16} strokeWidth={3} /> : state === "some" ? <Minus size={16} strokeWidth={3} /> : null}
      </span>
      <TagDot color={color} />
      <span className="min-w-0 flex-1 font-display font-semibold break-words text-ink">{label}</span>
      {note ? <span className="shrink-0 text-small text-ink-muted">{note}</span> : null}
    </button>
  );
}
