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
