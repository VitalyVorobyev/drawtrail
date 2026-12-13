import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import { Banner, BannerButton, BannerLink } from "./Banner";

test("announces its title and sentence politely, with its one button and links", async () => {
  const onClick = vi.fn();
  render(
    <Banner title="Can't reach the studio." icon={<svg data-testid="icon" />} action={<BannerButton onClick={onClick}>Retry</BannerButton>}>
      Still trying. <BannerLink href="/copy">Browse the copy</BannerLink>
    </Banner>,
  );

  const status = screen.getByRole("status");
  expect(status.textContent).toContain("Can't reach the studio.");
  expect(status.textContent).toContain("Still trying.");
  expect(screen.getByRole("link", { name: "Browse the copy" }).getAttribute("href")).toBe("/copy");
  // The icon is decoration, hidden from assistive technology.
  expect(screen.getByTestId("icon").closest("[aria-hidden]")?.getAttribute("aria-hidden")).toBe("true");

  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onClick).toHaveBeenCalledOnce();
});

test("tones and the stage change the colours, nothing else", () => {
  const { rerender } = render(<Banner title="Info" />);
  const info = screen.getByRole("status").className;
  expect(info).toContain("bg-accent-soft");

  rerender(<Banner tone="danger" title="Danger" />);
  const danger = screen.getByRole("status").className;
  expect(danger).toContain("bg-danger-soft");
  expect(danger).not.toContain("bg-accent-soft");

  rerender(<Banner onStage title="Stage" />);
  expect(screen.getByRole("status").className).toContain("bg-stage-raised");
});

test("its button is out of reach while disabled", () => {
  render(
    <Banner
      title="A copy"
      action={
        <BannerButton disabled onStage>
          Sync now
        </BannerButton>
      }
    />,
  );
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sync now" }).disabled).toBe(true);
});
