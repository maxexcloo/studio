import type { Page } from "@playwright/test";

import { expect, open, test } from "./fixtures";

const picker = (page: Page) => page.getByRole("dialog", { name: "Model", exact: true });
const chip = (page: Page, name: RegExp) =>
  page
    .getByRole("group", { name: "Generation Inputs", exact: true })
    .getByRole("button", { name })
    .first();

test("The model picker heads models Fast, Quality, then Cloud, and Fast runs the model it names @shared", async ({
  page,
}) => {
  let asked = "";
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    asked = (route.request().postDataJSON() as { model: string }).model;
    await route.fulfill({ status: 400, json: { error: "Not run here" } });
  });
  await open(page, "/create");
  await chip(page, /Fixture Image/).click();
  await expect(
    picker(page)
      .locator("p")
      .filter({ hasText: /^(Fast|Quality|Cloud)$/ }),
  ).toHaveText(["Fast", "Quality", "Cloud"]);
  await picker(page).getByRole("button", { name: "Fast · Fixture Cold", exact: true }).click();
  await expect(chip(page, /^Fast · Fixture Cold$/)).toBeVisible();
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A pier at low tide");
  await page.getByRole("button", { name: "Generate Image", exact: true }).click();
  await expect.poll(() => asked).toBe("fixture-cold");
});

test("Settings lets Image Model be Fast, naming the model it comes to @shared", async ({
  page,
}) => {
  let saved: unknown;
  await page.route("**/api/preferences", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    saved = route.request().postDataJSON();
    await route.fulfill({ status: 204 });
  });
  await open(page, "/settings/models");
  const row = (label: string) =>
    page
      .getByText(label, { exact: true })
      .locator("xpath=ancestor::div[contains(@class,'@container')][1]");
  await expect(row("Image Model: Fast")).toContainText("Automatic · Fixture Cold");
  await expect(row("Image Model: Quality")).toContainText("Automatic · Fixture Image");
  await expect(row("Video Model: Fast")).toContainText("None");
  await row("Image Model").getByRole("button").click();
  await page.getByRole("button", { name: "Fast · Fixture Cold", exact: true }).click();
  await expect.poll(() => saved).toEqual({ imageModel: "fast" });
});

test("Library turns a whole class of models off from its menu @shared", async ({ page }) => {
  const off: string[] = [];
  await page.route("**/api/library/items/models/**", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const e = route.request().postDataJSON() as { data: { enabled?: boolean }; id: string };
    if (e.data.enabled === false) off.push(e.id);
    await route.fulfill({ json: e });
  });
  await open(page, "/administration/models");
  await page
    .getByRole("dialog", { name: "Administration" })
    .getByRole("button", { name: "More", exact: true })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Enabled" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Fast Images", exact: true }).click();
  await expect.poll(() => off).toEqual(["fixture-cold"]);
});
