import { X } from "lucide-react";
import { useId, useState } from "react";

import { t } from "../messages";
import { inputClass, labelClass } from "../ui/Field";

export const MAX_TAG_CHARS = 50;

/** How tags are compared: case and surrounding space do not make a new tag. */
export function tagKey(label: string): string {
  return label.trim().toLocaleLowerCase();
}

/** `labels` with `label` added, unless it is empty or already there. */
export function addTag(labels: readonly string[], label: string): string[] {
  const clean = label.trim().replace(/\s+/g, " ").slice(0, MAX_TAG_CHARS);
  if (!clean || labels.some((existing) => tagKey(existing) === tagKey(clean))) return [...labels];
  return [...labels, clean];
}

/** Known tags worth offering: not on the work yet, matching what is typed, most used first. */
export function suggestTags(
  known: readonly { label: string; artwork_count: number }[],
  current: readonly string[],
  typed: string,
  limit = 8,
): string[] {
  const taken = new Set(current.map(tagKey));
  const query = tagKey(typed);
  return [...known]
    .filter((tag) => !taken.has(tagKey(tag.label)) && (query === "" || tagKey(tag.label).includes(query)))
    .sort((a, b) => b.artwork_count - a.artwork_count || a.label.localeCompare(b.label))
    .slice(0, limit)
    .map((tag) => tag.label);
}

export interface TagInputProps {
  labels: readonly string[];
  /** Every tag in the library, for suggestions. */
  known: readonly { label: string; artwork_count: number }[];
  onChange: (labels: string[]) => void;
  /** Show the tags only. */
  readOnly?: boolean;
}

/** Tags as chips: type and press Enter (or a comma) to add, tap a suggestion, tap the cross to remove. */
export function TagInput({ labels, known, onChange, readOnly = false }: TagInputProps) {
  const [typed, setTyped] = useState("");
  const id = useId();
  const suggestions = readOnly ? [] : suggestTags(known, labels, typed);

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
              className="flex h-9 items-center rounded-pill bg-accent-soft pl-3 font-display text-small font-semibold text-ink"
            >
              <span className="max-w-48 truncate">{label}</span>
              {readOnly ? (
                <span className="w-3" />
              ) : (
                <button
                  type="button"
                  aria-label={t("tags.remove", { tag: label })}
                  onClick={() => onChange(labels.filter((existing) => existing !== label))}
                  className="ml-0.5 grid size-9 place-items-center rounded-pill text-ink-muted hover:text-ink"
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
          {suggestions.map((label) => (
            <li key={label}>
              <button
                type="button"
                // Keep the field from blurring (and adding half-typed text) before the tap lands.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => add(label)}
                className="h-9 rounded-pill border-2 border-dashed border-line px-3 font-display text-small font-semibold text-ink-muted hover:border-accent hover:text-ink"
              >
                <span aria-hidden="true">+ </span>
                <span className="sr-only">{t("tags.add")} </span>
                {label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
