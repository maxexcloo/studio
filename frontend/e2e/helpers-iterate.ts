// What the Iterate specs share.
import type { Locator, Page } from "@playwright/test";

import { expect, open } from "./fixtures";
import { pick } from "./helpers";

export const prompt = (page: Page) => page.getByRole("textbox", { name: "Prompt", exact: true });

/** Where a change or a variation is sent for Studio to write and run. */
export const TRAIL_STEP = "**/api/plugins/chat/assistant/trail-step";

/** Opens Iterate on a trail of its own, so no other spec's steps show. */
export async function freshTrail(page: Page) {
  await open(page, "/iterate");
  await newTrail(page);
}

/** The list of trails: a sidebar on desktop, opened from the trail's header on phones. */
export const trailList = (page: Page) =>
  page.getByRole("complementary", { name: "Iterate", exact: true });
export const row = (page: Page, name: string) =>
  trailList(page).locator("[data-trail]").filter({ hasText: name });
export const backToTrails = (page: Page) =>
  page.getByRole("button", { name: "Iterate", exact: true }).click();
/**
 * Opens a trail from the list, searched for by name so other specs' trails arriving can't move its
 * row from under the tap.
 */
export async function openFromList(page: Page, name: string) {
  await page.getByRole("textbox", { name: "Search Iterate", exact: true }).fill(name);
  await row(page, name).getByRole("button").first().click();
}

/** Starts a new trail; on a phone an empty one, which may still follow another spec's, has New Iterate only in its list. */
export async function newTrail(page: Page) {
  const button = page.getByRole("button", { name: "New Iterate", exact: true });
  const empty = page.getByText("No Steps", { exact: true });
  await expect(button.or(empty).first()).toBeVisible();
  if (!(await button.isVisible())) await backToTrails(page);
  await button.click();
  await expect(empty).toBeVisible();
}

export async function send(page: Page, text: string) {
  await prompt(page).fill(text);
  await page.getByRole("button", { name: /^Generate/ }).click();
}

/** The results of the step with this heading. */
export const pictures = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true }).locator("[data-id]:not([inert] *)");

/** Animates a step's first picture with a motion of the person's own, from its Animate menu. */
export async function animate(page: Page, step: Locator) {
  await step.getByRole("button", { name: "Animate", exact: true }).first().click();
  await pick(page, "Custom…");
  const dialog = page.getByRole("dialog", { name: "Custom Motion" });
  await dialog.getByRole("textbox", { name: "Motion" }).fill("it turns in the wind");
  await dialog.getByRole("button", { name: "Animate", exact: true }).click();
}
