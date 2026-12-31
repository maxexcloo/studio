import type { Page } from "@playwright/test";

import { expect, isPhone, open, ownAppearance, test } from "./fixtures";

test.use({ reducedMotion: "no-preference" });

test("A segmented control's pill opens in place, then follows the choice @shared", async ({
  page,
}) => {
  await ownAppearance(page, { motion: "standard" });
  await open(page, "/settings/appearance");
  const control = page.getByRole("radiogroup", { name: "Animations", exact: true });
  const pill = control.locator(".tabs__indicator");
  const onChoice = () =>
    control.evaluate((el) => {
      const box = (s: string) => el.querySelector(s)!.getBoundingClientRect();
      const a = box(".tabs__indicator"),
        b = box(".tabs__tab[data-checked]");
      return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.width - b.width));
    });
  await expect(pill).toBeVisible();
  expect(await onChoice()).toBeLessThan(1);
  await control.getByRole("radio", { name: "Fast", exact: true }).click({ force: true });
  await expect(page.locator("html")).toHaveAttribute("data-motion", "fast");
  await expect.poll(onChoice).toBeLessThan(1);
});

/** Presses the output `name` in the composer and holds its motion at the start: where its surface and Generate were before, at that moment and once it lands. */
const swapped = (page: Page, name: string) =>
  page.getByRole("form", { name: "Composer", exact: true }).evaluate(async (form, name) => {
    const surface = form.querySelector(":scope > [aria-hidden]")!,
      top = () => surface.getBoundingClientRect().top,
      foot = () => form.querySelector("[data-rides] [data-send]")!.getBoundingClientRect().bottom;
    const before = { top: top(), foot: foot() };
    [...form.querySelectorAll("a")].find((a) => a.textContent.trim() === name)!.click();
    let moving: Animation[] = [];
    for (let i = 0; i < 300 && !moving.length; i++) {
      await new Promise(requestAnimationFrame);
      moving = surface.getAnimations().filter((a) => !(a instanceof CSSTransition));
    }
    const all = form
      .getAnimations({ subtree: true })
      .filter((a) => !(a instanceof CSSTransition) && !(a instanceof CSSAnimation));
    for (const a of all) {
      a.pause();
      a.currentTime = 0;
    }
    const start = { top: top(), foot: foot() };
    for (const a of all) a.finish();
    await new Promise(requestAnimationFrame);
    return { before, start, end: { top: top(), foot: foot() }, moved: moving.length };
  }, name);

test("The composer slides to its new height as its output swaps, its foot row still", async ({
  page,
}) => {
  test.skip(isPhone(page), "A phone's composer is a sheet");
  // Audio's model without instructions, whose field makes Audio as tall as an image's two rows.
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch(),
      json = await response.json();
    for (const { capabilities: caps } of json.data)
      if (caps.kind === "audio") delete caps.instructions;
    await route.fulfill({ response, json });
  });
  await ownAppearance(page, { motion: "standard" });
  await open(page, "/create");
  const form = page.getByRole("form", { name: "Composer", exact: true });
  await expect(form.getByRole("group", { name: "Generation Inputs", exact: true })).toBeVisible();
  await expect(form.locator("[data-rides] [data-send]")).toBeVisible();
  // Audio then has a row fewer, so the dock grows shorter.
  const { before, start, end, moved } = await swapped(page, "Audio");
  expect(moved).toBe(1);
  expect(Math.abs(start.top - before.top)).toBeLessThan(2);
  expect(Math.abs(end.top - before.top)).toBeGreaterThan(8);
  expect(Math.abs(start.foot - before.foot)).toBeLessThan(2);
  expect(Math.abs(end.foot - before.foot)).toBeLessThan(2);
});
