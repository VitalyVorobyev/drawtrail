import { useId, useState } from "react";
import type { ReactNode } from "react";

import { cn } from "../lib/cn";

export const labelClass = "text-small font-medium text-ink-muted";
export const inputClass =
  "h-11 w-full min-w-0 rounded-control border-2 border-line bg-paper px-3 text-ink placeholder:text-ink-muted/80 focus:border-accent";

export interface CommitFieldProps {
  label: string;
  /** The saved value. */
  value: string;
  /** Called with the trimmed text when the field loses focus or Enter is pressed, if it changed. */
  onCommit: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
  /** Suggestions offered while typing. */
  suggestions?: readonly string[];
  /** Keep the label for assistive technology only; the placeholder says what goes here. */
  hideLabel?: boolean;
  className?: string;
  inputClassName?: string;
}

/**
 * A text field that saves by itself: nothing is sent while typing, the value is committed when
 * the field is left or Enter is pressed. Escape puts the saved value back.
 */
export function CommitField({
  label,
  value,
  onCommit,
  placeholder,
  maxLength,
  suggestions,
  hideLabel = false,
  className,
  inputClassName,
}: CommitFieldProps) {
  const id = useId();
  const listId = useId();
  const [draft, setDraft] = useState(value);
  // Follow the saved value when it changes from outside (another work, a save that trimmed it).
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }

  const commit = () => {
    const next = draft.trim();
    if (next !== draft) setDraft(next);
    if (next !== value) onCommit(next);
  };

  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <label htmlFor={id} className={hideLabel ? "sr-only" : labelClass}>
        {label}
      </label>
      <input
        id={id}
        value={draft}
        placeholder={placeholder}
        maxLength={maxLength}
        autoComplete="off"
        enterKeyHint="done"
        list={suggestions ? listId : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          else if (event.key === "Escape" && draft !== value) {
            // Undo the typing, and keep Escape from also closing what the field sits in.
            event.stopPropagation();
            setDraft(value);
          }
        }}
        className={cn(inputClass, inputClassName)}
      />
      {suggestions ? (
        <datalist id={listId}>
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      ) : null}
    </div>
  );
}

export interface SegmentedProps<Value extends string> {
  /** What is being chosen; the group's name for assistive technology. */
  label: string;
  value: Value;
  options: readonly { value: Value; label: string; icon?: ReactNode }[];
  onChange: (value: Value) => void;
  hideLabel?: boolean;
  className?: string;
}

/** A small set of exclusive choices, side by side. Radio buttons underneath, so arrows move between them. */
export function Segmented<Value extends string>({ label, value, options, onChange, hideLabel = false, className }: SegmentedProps<Value>) {
  const name = useId();
  return (
    <fieldset className={cn("min-w-0", className)}>
      <legend className={hideLabel ? "sr-only" : cn(labelClass, "mb-1")}>{label}</legend>
      <div className="flex gap-1 rounded-control bg-paper-sunk p-1">
        {options.map((option) => (
          <label
            key={option.value}
            className={cn(
              "flex h-9 min-w-0 flex-1 cursor-pointer pointer-coarse:h-11 items-center justify-center gap-1.5 rounded-[0.5rem] px-2 text-center font-display text-small font-semibold",
              "has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
              value === option.value ? "bg-paper-raised text-ink shadow-lift" : "text-ink-muted hover:text-ink",
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.icon ? <span aria-hidden="true">{option.icon}</span> : null}
            <span className="truncate">{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
