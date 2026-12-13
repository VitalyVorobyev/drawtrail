import { X } from "lucide-react";
import { useId, useState } from "react";

import type { Tag } from "../api/types";
import { t } from "../messages";
import { TagDot } from "../tags/TagDot";
import { MAX_TAG_CHARS, cleanTagLabel, suggestTags, tagKey } from "../tags/tagLogic";
import { inputClass, labelClass } from "../ui/Field";

/** `labels` with `label` added, unless it is empty or already there. */
export function addTag(labels: readonly string[], label: string): string[] {
  const clean = cleanTagLabel(label);
  if (!clean || labels.some((existing) => tagKey(existing) === tagKey(clean))) return [...labels];
  return [...labels, clean];
}

/** What the field needs to know of a tag of the library. */
export type KnownTag = Pick<Tag, "label" | "artwork_count"> & { color?: Tag["color"] };

export interface TagInputProps {
  labels: readonly string[];
  /** Every tag in the library: for suggestions, and for the colours of the chips. */
  known: readonly KnownTag[];
  onChange: (labels: string[]) => void;
  /** Show the tags only. */
  readOnly?: boolean;
}

/**
 * Tags as chips, each with its tag's colour: type and press Enter (or a comma) to add, tap a
 * suggestion (the most used tags come first), tap the cross to remove.
 */
export function TagInput({ labels, known, onChange, readOnly = false }: TagInputProps) {
  const [typed, setTyped] = useState("");
  const id = useId();
  const suggestions = readOnly ? [] : suggestTags(known, labels, typed);
  const colorOf = (label: string) => known.find((tag) => tagKey(tag.label) === tagKey(label))?.color;

  const add = (label: string) => {
    const next = addTag(labels, label);
    if (next.length !== labels.length) onChange(next);
    setTyped("");
  };

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={readOnly ? undefined : id} className={labelClass}>
        {t("tags.label")}
      </label>
      {labels.length > 0 ? (
        <ul aria-label={t("tags.current")} className="flex flex-wrap gap-1.5">
          {labels.map((label) => (
            <li
              key={label}
              className="flex h-9 items-center gap-1.5 rounded-pill bg-accent-soft pl-3 pointer-coarse:h-11 font-display text-small font-semibold text-ink"
            >
              <TagDot color={colorOf(label)} />
              <span className="max-w-48 truncate">{label}</span>
              {readOnly ? (
                <span className="w-1.5" />
              ) : (
                <button
                  type="button"
                  aria-label={t("tags.remove", { tag: label })}
                  onClick={() => onChange(labels.filter((existing) => existing !== label))}
                  className="-ml-1 grid size-9 place-items-center rounded-pill text-ink-muted hover:text-ink pointer-coarse:size-11"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {readOnly ? null : (
        <input
          id={id}
          value={typed}
          maxLength={MAX_TAG_CHARS}
          autoComplete="off"
          autoCapitalize="none"
          enterKeyHint="done"
          placeholder={t("tags.placeholder")}
          onChange={(event) => {
            const text = event.target.value;
            if (text.endsWith(",")) add(text.slice(0, -1));
            else setTyped(text);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && typed.trim()) {
              event.preventDefault();
              add(typed);
            } else if (event.key === "Backspace" && typed === "" && labels.length > 0) {
              onChange(labels.slice(0, -1));
            }
          }}
          onBlur={() => {
            if (typed.trim()) add(typed);
          }}
          className={inputClass}
        />
      )}
      {suggestions.length > 0 ? (
        <ul aria-label={t("tags.suggestions")} className="flex flex-wrap gap-1.5">
          {suggestions.map((tag) => (
            <li key={tag.label}>
              <button
                type="button"
                // Keep the field from blurring (and adding half-typed text) before the tap lands.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => add(tag.label)}
                className="flex h-9 items-center gap-1.5 rounded-pill pointer-coarse:h-11 border-2 border-dashed border-line px-3 font-display text-small font-semibold text-ink-muted hover:border-accent hover:text-ink"
              >
                <TagDot color={tag.color} />
                <span>
                  <span aria-hidden="true">+ </span>
                  <span className="sr-only">{t("tags.add")} </span>
                  {tag.label}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
