import type { Page } from "@playwright/test";

import { expect, isPhone, noImageModel, open, test } from "./fixtures";

const picker = (page: Page) => page.getByRole("dialog", { name: "Model", exact: true });
const chip = (page: Page, name: RegExp) =>
  page
    .getByRole("group", { name: "Generation Inputs", exact: true })
    .getByRole("button", { name })
    .first();

test("The model picker heads models by class and family, then Cloud, and Fast runs the model it names @shared", async ({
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
      .filter({ hasText: /^(Fast|Quality|Cloud)( · .+)?$/ }),
  ).toHaveText(["Fast · Other", "Quality · SDXL", "Quality · Other", "Cloud"]);
  await picker(page).getByRole("button", { name: "Fast · Fixture Cold", exact: true }).click();
  await expect(chip(page, /^Fixture Cold$/)).toBeVisible();
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A pier at low tide");
  await page.getByRole("button", { name: "Generate Image", exact: true }).click();
  await expect.poll(() => asked).toBe("fixture-cold");
});

test("Images start as Draft, and one press switches to Quality and back", async ({ page }) => {
  const asked: { model: string; request: { size?: string } }[] = [];
  await noImageModel(page);
  await page.route("**/api/jobs", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    asked.push(route.request().postDataJSON());
    await route.fulfill({ status: 400, json: { error: "Not run here" } });
  });
  await open(page, "/create");
  const mode = (name: string) =>
    page.getByRole("radiogroup", { name: "Mode" }).getByRole("radio", { name, exact: true });
  const generate = async () => {
    const before = asked.length;
    await page.getByRole("button", { name: "Generate Image", exact: true }).click();
    await expect.poll(() => asked.length).toBe(before + 1);
    return asked.at(-1)!;
  };
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("A pier at low tide");
  // A phone's chips come back once its prompt is done.
  if (isPhone(page)) await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(mode("Draft")).toBeChecked();
  await expect(chip(page, /^Size/)).toContainText("1:1 · 1K");
  expect(await generate()).toMatchObject({
    model: "fixture-cold",
    request: { size: "1024x1024" },
  });
  await page.getByText("Quality", { exact: true }).first().click();
  await expect(mode("Quality")).toBeChecked();
  const full = await generate();
  expect(full.model).toBe("fixture-image");
  // The model's own size, unsaid.
  expect(full.request.size ?? "").toBe("");
  await page.getByText("Draft", { exact: true }).first().click();
  await expect(mode("Draft")).toBeChecked();
  expect((await generate()).model).toBe("fixture-cold");
});

test("Settings lets Image Model be Fast, naming the model it comes to @shared", async ({
  page,
}) => {
  let saved: unknown;
  await noImageModel(page);
  await page.route("**/api/preferences", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    saved = route.request().postDataJSON();
    await route.fulfill({ status: 204 });
  });
  await open(page, "/settings/models");
  // The standard rows, as the Uncensored box below has the same.
  const row = (label: string) =>
    page
      .getByText(label, { exact: true })
      .first()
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
