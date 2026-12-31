// What the Iterate specs share.
import type { Locator, Page } from "@playwright/test";

import { expect, open } from "./fixtures";
import { pick, shown } from "./helpers";

export const prompt = (page: Page) => page.getByRole("textbox", { name: "Prompt", exact: true });

/** Where a change or a variation is sent for Studio to write and run. */
export const TRAIL_STEP = "**/api/assistant/trail-step";

/** Opens Iterate, at its old address, which lists the trails alone, on a trail of its own, so no other spec's steps show. */
export async function freshTrail(page: Page) {
  await open(page, "/iterate");
  await newTrail(page);
}

/** Chat's list, which holds the trails: a sidebar on desktop, opened from the trail's header on phones. */
export const trailList = (page: Page) =>
  page
    .getByRole("complementary", { name: "Chats", exact: true })
    .or(page.getByRole("region", { name: "Chats", exact: true }));
/** Opens a row's menu, with a right-click, or a hold on a phone. */
export const rowMenu = (page: Page, name: string) =>
  row(page, name).dispatchEvent("contextmenu", { clientX: 60, clientY: 200 });
export const row = (page: Page, name: string) =>
  trailList(page).locator("[data-trail]").filter({ hasText: name });
export const backToTrails = (page: Page) =>
  page.getByRole("button", { name: "Chats", exact: true }).click();
/**
 * Opens a trail from the list, searched for by name so other specs' trails arriving can't move its
 * row from under the tap.
 */
export async function openFromList(page: Page, name: string) {
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill(name);
  await row(page, name).getByRole("link").click();
}

/** Starts a new trail; on a phone an empty one, which may still follow another spec's, has New Session only in its list. */
export async function newTrail(page: Page) {
  const button = page.getByRole("button", { name: "New Session", exact: true });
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
  page.getByRole("region", { name, exact: true }).locator(`[data-id]${shown}`);

/** Animates a step's first picture with a motion of the person's own, from its Animate menu. */
export async function animate(page: Page, step: Locator) {
  await step.getByRole("button", { name: "Animate", exact: true }).first().click();
  await pick(page, "Custom…");
  const dialog = page.getByRole("dialog", { name: "Custom Motion" });
  await dialog.getByRole("textbox", { name: "Motion" }).fill("it turns in the wind");
  await dialog.getByRole("button", { name: "Animate", exact: true }).click();
}
