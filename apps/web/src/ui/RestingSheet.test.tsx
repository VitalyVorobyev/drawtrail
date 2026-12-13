import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";

import { t } from "../messages";
import { RestingSheet } from "./RestingSheet";
import type { Rest } from "./sheetRests";

function Harness({ log }: { log: string[] }) {
  const [rest, setRest] = useState<Rest>("peek");
  return (
    <RestingSheet
      label="About this drawing"
      rest={rest}
      onRest={(next) => {
        log.push(next);
        if (next !== "closed") setRest(next);
      }}
    >
      <p>Title and date</p>
      <input aria-label="A field" />
    </RestingSheet>
  );
}

test("is a plain region, not a dialog: no modal, and its content stays reachable", async () => {
  render(<Harness log={[]} />);
  expect(screen.getByRole("complementary", { name: "About this drawing" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  await userEvent.tab();
  // The grip is the first stop: tab order is the page order, with no trap around the sheet.
  expect(document.activeElement?.getAttribute("aria-label")).toBe(t("viewer.sheet.expand"));
});

test("the grip taps between the two rests and says which it will go to", async () => {
  const log: string[] = [];
  render(<Harness log={log} />);
  const grip = screen.getByRole("button", { name: t("viewer.sheet.expand") });
  expect(grip.getAttribute("aria-expanded")).toBe("false");

  await userEvent.click(grip);
  const lower = screen.getByRole("button", { name: t("viewer.sheet.collapse") });
  expect(lower.getAttribute("aria-expanded")).toBe("true");
  await userEvent.click(lower);

  expect(log).toEqual(["expanded", "peek"]);
});

test("Arrow Up and Arrow Down on the grip move between the rests", async () => {
  const log: string[] = [];
  render(<Harness log={log} />);
  screen.getByRole("button", { name: t("viewer.sheet.expand") }).focus();
  await userEvent.keyboard("{ArrowDown}{ArrowUp}{ArrowDown}");
  // Down at the peek does nothing (the close button closes); up expands; down comes back.
  expect(log).toEqual(["expanded", "peek"]);
});

test("the close button closes; dragging the grip up expands, and dragging down from the peek closes", async () => {
  const log: string[] = [];
  render(<Harness log={log} />);
  const grip = screen.getByRole("button", { name: t("viewer.sheet.expand") });
  grip.setPointerCapture = () => {};

  fireEvent.pointerDown(grip, { clientY: 500, pointerId: 1 });
  fireEvent.pointerMove(grip, { clientY: 400, pointerId: 1 });
  fireEvent.pointerUp(grip, { clientY: 400, pointerId: 1 });
  // The click that ends a drag is not a tap.
  fireEvent.click(grip);
  expect(log).toEqual(["expanded"]);

  const lowered = screen.getByRole("button", { name: t("viewer.sheet.collapse") });
  lowered.setPointerCapture = () => {};
  fireEvent.pointerDown(lowered, { clientY: 300, pointerId: 1 });
  fireEvent.pointerMove(lowered, { clientY: 420, pointerId: 1 });
  fireEvent.pointerUp(lowered, { clientY: 420, pointerId: 1 });
  fireEvent.click(lowered);
  expect(log).toEqual(["expanded", "peek"]);

  await userEvent.click(screen.getByRole("button", { name: t("viewer.hideDetails") }));
  expect(log.at(-1)).toBe("closed");
});
