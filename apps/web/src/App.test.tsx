import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { App } from "./App";
import { t } from "./messages";

test("renders the app name from the message catalogue", () => {
  render(<App />);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(t("app.name"));
});
