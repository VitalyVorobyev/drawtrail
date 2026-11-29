import type { PartialDate } from "../api/types";
import { t } from "../messages";

/**
 * A creation date as precisely as it is known: "14 March 2024", "March 2024", "2024", or the
 * catalogue's "unknown" text. Never invents a day or month that was not recorded, and never
 * shifts by time zone: the value is a calendar date, not an instant.
 */
export function formatPartialDate(date: PartialDate, locale = "en-GB"): string {
  const unknown = t("date.unknown");
  const value = date.value;
  if (date.precision === "unknown" || !value) return unknown;

  const [year, month, day] = value.split("-").map(Number);
  if (year === undefined || !Number.isInteger(year)) return unknown;
  if (date.precision === "year") return String(year);

  if (month === undefined || !(month >= 1 && month <= 12)) return String(year);
  const monthIndex = month - 1;
  if (date.precision === "month" || day === undefined || !(day >= 1 && day <= 31)) {
    return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(Date.UTC(year, monthIndex, 1));
  }
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    Date.UTC(year, monthIndex, day),
  );
}

/** What the date editor holds: each part as typed, empty when not given. */
export interface DateFields {
  year: string;
  month: string;
  day: string;
}

export const NO_DATE: DateFields = { year: "", month: "", day: "" };

/** Earliest and latest year the editor accepts. */
export const MIN_YEAR = 1900;

export function daysInMonth(year: number, month: number): number {
  // Day 0 of the next month is the last day of this one; UTC so no zone can shift it.
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const pad = (value: number, width: number) => String(value).padStart(width, "0");

/** The parts of a stored date, only as far as its precision goes. */
export function fieldsOfDate(date: PartialDate): DateFields {
  if (date.precision === "unknown" || !date.value) return NO_DATE;
  const [year = "", month = "", day = ""] = date.value.split("-");
  return {
    year,
    month: date.precision === "year" ? "" : String(Number(month) || ""),
    day: date.precision === "day" ? String(Number(day) || "") : "",
  };
}

/**
 * The date to store for what was entered, as precisely as it was entered and no further: a year
 * alone is a year, a year and a month is a month, all three are a day. No year means unknown,
 * whatever else is filled in. A day without a month is ignored; a day past the end of its month
 * becomes the last day. `null` when the year is not a usable year (nothing should be saved).
 */
export function dateFromFields(fields: DateFields, currentYear = new Date().getFullYear()): PartialDate | null {
  const yearText = fields.year.trim();
  if (yearText === "") return { precision: "unknown", value: null };
  if (!/^\d{4}$/.test(yearText)) return null;
  const year = Number(yearText);
  if (year < MIN_YEAR || year > currentYear) return null;

  const month = Number(fields.month);
  if (!Number.isInteger(month) || month < 1 || month > 12) return { precision: "year", value: pad(year, 4) };

  const day = Number(fields.day);
  if (!Number.isInteger(day) || day < 1) return { precision: "month", value: `${pad(year, 4)}-${pad(month, 2)}` };
  return { precision: "day", value: `${pad(year, 4)}-${pad(month, 2)}-${pad(Math.min(day, daysInMonth(year, month)), 2)}` };
}

export function sameDate(a: PartialDate, b: PartialDate): boolean {
  return a.precision === b.precision && (a.value ?? null) === (b.value ?? null);
}

/** Whole years from a birthday to a day, both as `[year, month, day]`. */
function yearsBetween(birth: readonly [number, number, number], day: readonly [number, number, number]): number {
  const hadBirthday = day[1] > birth[1] || (day[1] === birth[1] && day[2] >= birth[2]);
  return day[0] - birth[0] - (hadBirthday ? 0 : 1);
}

/**
 * How old someone born on `birthDate` (`YYYY-MM-DD`) was when a work was made, only as finely
 * as the creation date allows (ADR 0009): one age for a day, and the youngest and oldest age the
 * period covers for a month or a year. `null` when either date is unknown or the work would
 * predate the birth.
 */
export function ageAt(birthDate: string | null | undefined, date: PartialDate): { min: number; max: number } | null {
  if (!birthDate || date.precision === "unknown" || !date.value) return null;
  const birth = birthDate.split("-").map(Number);
  const [by, bm, bd] = birth;
  if (birth.length !== 3 || by === undefined || bm === undefined || bd === undefined || birth.some((part) => !Number.isInteger(part))) {
    return null;
  }
  const [year, month, day] = date.value.split("-").map(Number);
  if (year === undefined || !Number.isInteger(year)) return null;

  const hasMonth = date.precision !== "year" && month !== undefined && month >= 1 && month <= 12;
  const hasDay = date.precision === "day" && hasMonth && day !== undefined && day >= 1;
  const firstMonth = hasMonth ? month : 1;
  const lastMonth = hasMonth ? month : 12;
  const first: [number, number, number] = [year, firstMonth, hasDay ? day : 1];
  const last: [number, number, number] = [year, lastMonth, hasDay ? day : daysInMonth(year, lastMonth)];

  const max = yearsBetween([by, bm, bd], last);
  if (max < 0) return null;
  return { min: Math.max(0, yearsBetween([by, bm, bd], first)), max };
}

/** "Age 9", or "Age 8 or 9" when the date is too loose to tell. Empty when it cannot be known. */
export function formatAge(age: { min: number; max: number } | null): string {
  if (!age) return "";
  return age.min === age.max ? t("date.age", { age: age.max }) : t("date.ageRange", { min: age.min, max: age.max });
}
