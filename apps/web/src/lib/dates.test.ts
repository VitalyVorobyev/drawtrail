import { describe, expect, test } from "vitest";

import { t } from "../messages";
import { formatPartialDate } from "./dates";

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
