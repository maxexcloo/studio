import type { Page } from "@playwright/test";

import { expect, open, test, unique } from "./fixtures";

const prompt = (page: Page) => page.getByRole("textbox", { name: "Prompt", exact: true });

/** Opens Iterate on a trail of its own, so no other spec's steps show. */
async function freshTrail(page: Page) {
  await open(page, "/iterate");
  await page.getByRole("button", { name: "New Trail", exact: true }).click();
  await expect(page.getByText("Start a Trail")).toBeVisible();
}

async function send(page: Page, text: string) {
  await prompt(page).fill(text);
  await page.getByRole("button", { name: /^Generate/ }).click();
}

test("A first step shows at once and fills in with its results", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A blue apple");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await expect(step).toBeVisible();
  // The field clears for the next step, as Chat's does.
  await expect(prompt(page)).toHaveValue("");
  await expect(step.locator("[data-id]").first()).toBeVisible();
  await expect(step.getByLabel("Generating")).toHaveCount(0);
});

test("New Trail starts an empty one @shared", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A green pear");
  await send(page, first);
  await expect(page.getByRole("region", { name: first, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New Trail", exact: true }).click();
  await expect(page.getByText("Start a Trail")).toBeVisible();
  await expect(page.getByRole("region", { name: first, exact: true })).toBeHidden();
});
