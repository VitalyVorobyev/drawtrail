import { describe, expect, test } from "vitest";

import { t } from "../messages";
import { MIN_YEAR, NO_DATE, ageAt, dateFromFields, daysInMonth, fieldsOfDate, formatAge, formatPartialDate } from "./dates";

describe("formatPartialDate", () => {
  test("a full date shows day, month and year", () => {
    expect(formatPartialDate({ precision: "day", value: "2024-03-14" })).toBe("14 March 2024");
  });

  test("a month shows no day", () => {
    expect(formatPartialDate({ precision: "month", value: "2024-07" })).toBe("July 2024");
  });

  test("a year shows only the year", () => {
    expect(formatPartialDate({ precision: "year", value: "2023" })).toBe("2023");
  });

  test("unknown says so, whatever the value", () => {
    expect(formatPartialDate({ precision: "unknown" })).toBe(t("date.unknown"));
    expect(formatPartialDate({ precision: "unknown", value: null })).toBe(t("date.unknown"));
    expect(formatPartialDate({ precision: "unknown", value: "2024" })).toBe(t("date.unknown"));
  });

  test("a precision without a value is unknown", () => {
    expect(formatPartialDate({ precision: "year", value: null })).toBe(t("date.unknown"));
    expect(formatPartialDate({ precision: "day", value: "" })).toBe(t("date.unknown"));
  });

  test("never shows more than the precision claims", () => {
    expect(formatPartialDate({ precision: "year", value: "2023-05-09" })).toBe("2023");
    expect(formatPartialDate({ precision: "month", value: "2023-05-09" })).toBe("May 2023");
  });

  test("shows what is there when the value is shorter than the precision", () => {
    expect(formatPartialDate({ precision: "day", value: "2023-05" })).toBe("May 2023");
    expect(formatPartialDate({ precision: "month", value: "2023" })).toBe("2023");
  });

  test("does not shift across a year boundary in any time zone", () => {
    expect(formatPartialDate({ precision: "day", value: "2024-01-01" })).toBe("1 January 2024");
    expect(formatPartialDate({ precision: "day", value: "2023-12-31" })).toBe("31 December 2023");
    expect(formatPartialDate({ precision: "month", value: "2024-01" })).toBe("January 2024");
  });

  test("garbage is unknown, not a crash", () => {
    expect(formatPartialDate({ precision: "day", value: "soon" })).toBe(t("date.unknown"));
    expect(formatPartialDate({ precision: "day", value: "2024-13-40" })).toBe("2024");
  });

  test("follows the locale it is given", () => {
    expect(formatPartialDate({ precision: "month", value: "2024-07" }, "en-US")).toBe("July 2024");
    expect(formatPartialDate({ precision: "day", value: "2024-03-14" }, "en-US")).toBe("March 14, 2024");
  });
});

describe("dateFromFields", () => {
  const year = 2026;

  test("stores exactly as much as was entered", () => {
    expect(dateFromFields({ year: "2023", month: "", day: "" }, year)).toEqual({ precision: "year", value: "2023" });
    expect(dateFromFields({ year: "2024", month: "7", day: "" }, year)).toEqual({ precision: "month", value: "2024-07" });
    expect(dateFromFields({ year: "2024", month: "3", day: "9" }, year)).toEqual({ precision: "day", value: "2024-03-09" });
  });

  test("no year is unknown, whatever else is filled in", () => {
    expect(dateFromFields(NO_DATE, year)).toEqual({ precision: "unknown", value: null });
    expect(dateFromFields({ year: " ", month: "7", day: "3" }, year)).toEqual({ precision: "unknown", value: null });
  });

  test("a day without a month is ignored", () => {
    expect(dateFromFields({ year: "2024", month: "", day: "12" }, year)).toEqual({ precision: "year", value: "2024" });
  });

  test("a day past the end of the month becomes its last day", () => {
    expect(dateFromFields({ year: "2023", month: "2", day: "31" }, year)).toEqual({ precision: "day", value: "2023-02-28" });
    expect(dateFromFields({ year: "2024", month: "2", day: "31" }, year)).toEqual({ precision: "day", value: "2024-02-29" });
  });

  test("a half-typed, ancient or future year saves nothing", () => {
    expect(dateFromFields({ year: "20", month: "", day: "" }, year)).toBeNull();
    expect(dateFromFields({ year: "1850", month: "", day: "" }, year)).toBeNull();
    expect(dateFromFields({ year: "2027", month: "", day: "" }, year)).toBeNull();
    expect(dateFromFields({ year: String(MIN_YEAR), month: "", day: "" }, year)).not.toBeNull();
  });

  test("round-trips through the editor's fields", () => {
    for (const date of [
      { precision: "day", value: "2024-03-09" },
      { precision: "month", value: "2024-11" },
      { precision: "year", value: "2023" },
      { precision: "unknown", value: null },
    ] as const) {
      expect(dateFromFields(fieldsOfDate(date), year)).toEqual(date);
    }
  });

  test("the fields never show more than the precision claims", () => {
    expect(fieldsOfDate({ precision: "year", value: "2023-05-09" })).toEqual({ year: "2023", month: "", day: "" });
    expect(fieldsOfDate({ precision: "month", value: "2023-05-09" })).toEqual({ year: "2023", month: "5", day: "" });
  });

  test("daysInMonth knows leap years", () => {
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2100, 2)).toBe(28);
    expect(daysInMonth(2025, 12)).toBe(31);
  });
});

describe("ageAt", () => {
  const birth = "2015-06-10";

  test("a full date gives one age, turning on the birthday", () => {
    expect(ageAt(birth, { precision: "day", value: "2025-06-09" })).toEqual({ min: 9, max: 9 });
    expect(ageAt(birth, { precision: "day", value: "2025-06-10" })).toEqual({ min: 10, max: 10 });
  });

  test("a month or a year gives the ages it covers, and no more than that", () => {
    expect(ageAt(birth, { precision: "month", value: "2025-06" })).toEqual({ min: 9, max: 10 });
    expect(ageAt(birth, { precision: "month", value: "2025-07" })).toEqual({ min: 10, max: 10 });
    expect(ageAt(birth, { precision: "year", value: "2023" })).toEqual({ min: 7, max: 8 });
  });

  test("the birth year starts at zero", () => {
    expect(ageAt(birth, { precision: "year", value: "2015" })).toEqual({ min: 0, max: 0 });
  });

  test("unknown dates, missing birthdays and works before the birth have no age", () => {
    expect(ageAt(birth, { precision: "unknown", value: null })).toBeNull();
    expect(ageAt(null, { precision: "year", value: "2023" })).toBeNull();
    expect(ageAt("soon", { precision: "year", value: "2023" })).toBeNull();
    expect(ageAt(birth, { precision: "year", value: "2014" })).toBeNull();
  });

  test("is worded as one age or as either of two", () => {
    expect(formatAge({ min: 9, max: 9 })).toBe(t("date.age", { age: 9 }));
    expect(formatAge({ min: 8, max: 9 })).toBe(t("date.ageRange", { min: 8, max: 9 }));
    expect(formatAge(null)).toBe("");
  });
});
