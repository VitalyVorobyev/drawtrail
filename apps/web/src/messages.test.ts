import { expect, test } from "vitest";

import { isMessageKey, messages, t } from "./messages";

test("returns the catalogue text", () => {
  expect(t("app.name")).toBe("DrawTrail");
});

test("fills placeholders, including numbers", () => {
  expect(t("viewer.by", { name: "Mika" })).toBe("by Mika");
  expect(t("import.summary.active", { done: 3, total: 12 })).toBe("Adding 3 of 12");
});

test("leaves a placeholder visible when its value is missing, so the gap is noticed", () => {
  expect(t("viewer.by")).toBe("by {name}");
  expect(t("viewer.by", {})).toBe("by {name}");
});

test("inserts values literally", () => {
  expect(t("viewer.by", { name: "{name} $& <b>" })).toBe("by {name} $& <b>");
});

test("knows which strings are keys", () => {
  expect(isMessageKey("nav.studio")).toBe(true);
  expect(isMessageKey("toString")).toBe(false);
});

test("no message is empty", () => {
  for (const [key, text] of Object.entries(messages)) expect(text.trim(), key).not.toBe("");
});
