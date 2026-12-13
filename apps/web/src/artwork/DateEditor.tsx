import { useId, useState } from "react";

import type { PartialDate } from "../api/types";
import { cn } from "../lib/cn";
import { MIN_YEAR, NO_DATE, ageAt, dateFromFields, daysInMonth, fieldsOfDate, formatAge, formatPartialDate, sameDate } from "../lib/dates";
import type { DateFields } from "../lib/dates";
import { t } from "../messages";
import { inputClass, labelClass } from "../ui/Field";

export interface DateEditorProps {
  date: PartialDate;
  /** The artist's birthday (`YYYY-MM-DD`), for "age when made". */
  birthDate: string | null;
  onChange: (date: PartialDate) => void;
}

function monthNames(locale = "en-GB"): string[] {
  const format = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
  return Array.from({ length: 12 }, (_, index) => format.format(Date.UTC(2024, index, 1)));
}

const chipClass = "h-9 pointer-coarse:h-11 rounded-pill border-2 px-3 font-display text-small font-semibold transition-colors";

/**
 * When a work was made, as loosely as it is remembered (ADR 0009). Only the year is needed for a
 * date; a month and a day sharpen it, and "I don't know" is an answer like any other. Whatever
 * is filled in is what gets stored: nothing is padded to a full date.
 */
export function DateEditor({ date, birthDate, onChange }: DateEditorProps) {
  const [fields, setFields] = useState<DateFields>(() => fieldsOfDate(date));
  const [seen, setSeen] = useState(date);
  if (!sameDate(seen, date)) {
    setSeen(date);
    setFields(fieldsOfDate(date));
  }
  const yearId = useId();
  const monthId = useId();
  const dayId = useId();
  const hintId = useId();

  const [thisYear] = useState(() => new Date().getFullYear());
  const entered = dateFromFields(fields, thisYear);
  const invalid = entered === null;
  const unknown = date.precision === "unknown";

  const apply = (next: DateFields) => {
    setFields(next);
    const value = dateFromFields(next, thisYear);
    if (value && !sameDate(value, date)) onChange(value);
  };

  const year = Number(fields.year);
  const month = Number(fields.month);
  const hasYear = /^\d{4}$/.test(fields.year);
  const hasMonth = hasYear && month >= 1 && month <= 12;
  const days = hasMonth ? daysInMonth(year, month) : 31;
  const age = formatAge(ageAt(birthDate, date));

  return (
    <fieldset className="min-w-0">
      <legend className={cn(labelClass, "mb-1")}>{t("date.legend")}</legend>
      <div className="grid grid-cols-[4.75rem_minmax(0,1fr)_5.5rem] gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={dayId} className="text-small text-ink-muted">
            {t("date.day")}
          </label>
          <select
            id={dayId}
            value={hasMonth ? fields.day : ""}
            disabled={!hasMonth}
            onChange={(event) => apply({ ...fields, day: event.target.value })}
            className={cn(inputClass, "px-2! disabled:opacity-50")}
          >
            <option value="">{t("date.any")}</option>
            {Array.from({ length: days }, (_, index) => (
              <option key={index + 1} value={String(index + 1)}>
                {index + 1}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={monthId} className="text-small text-ink-muted">
            {t("date.month")}
          </label>
          <select
            id={monthId}
            value={hasYear ? fields.month : ""}
            disabled={!hasYear}
            onChange={(event) => apply({ ...fields, month: event.target.value, day: event.target.value ? fields.day : "" })}
            className={cn(inputClass, "px-2! disabled:opacity-50")}
          >
            <option value="">{t("date.any")}</option>
            {monthNames().map((name, index) => (
              <option key={name} value={String(index + 1)}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={yearId} className="text-small text-ink-muted">
            {t("date.year")}
          </label>
          <input
            id={yearId}
            inputMode="numeric"
            maxLength={4}
            autoComplete="off"
            placeholder={String(thisYear)}
            value={fields.year}
            aria-invalid={invalid ? true : undefined}
            aria-describedby={hintId}
            onChange={(event) => {
              const text = event.target.value.replace(/\D/g, "").slice(0, 4);
              const next = { ...fields, year: text };
              // Saved as soon as it is a whole year; an emptied field waits for the blur, so
              // retyping a year does not pass through "unknown" on the way.
              if (text.length === 4) apply(next);
              else setFields(next);
            }}
            onBlur={() => apply(fields.year === "" ? NO_DATE : fields)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            className={cn(inputClass, "px-2! text-center", invalid && "border-danger!")}
          />
        </div>
      </div>

      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={unknown}
          onClick={() => apply(NO_DATE)}
          className={cn(chipClass, unknown ? "border-accent bg-accent-soft text-ink" : "border-line text-ink hover:border-accent")}
        >
          {t("date.dontKnow")}
        </button>
        {[thisYear, thisYear - 1].map((option, index) => {
          const chosen = date.precision === "year" && date.value === String(option);
          return (
            <button
              key={option}
              type="button"
              aria-pressed={chosen}
              onClick={() => apply({ year: String(option), month: "", day: "" })}
              className={cn(chipClass, chosen ? "border-accent bg-accent-soft text-ink" : "border-line text-ink hover:border-accent")}
            >
              {index === 0 ? t("date.thisYear") : t("date.lastYear")}
            </button>
          );
        })}
      </div>

      <p id={hintId} aria-live="polite" className={cn("mt-2 text-small", invalid ? "text-danger" : "text-ink-muted")}>
        {invalid
          ? t("date.invalidYear", { min: MIN_YEAR, max: thisYear })
          : unknown
            ? t("date.unknownHint")
            : age
              ? t("date.savedWithAge", { date: formatPartialDate(date), age })
              : t("date.saved", { date: formatPartialDate(date) })}
      </p>
    </fieldset>
  );
}
