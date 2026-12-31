import type { Page } from "@playwright/test";

import { expect, holdFirst, isPhone, test } from "./fixtures";
import {
  browser,
  civitaiPictures,
  civitaiViewer,
  openSource,
  sheet,
  showTab,
} from "./helpers-browse";

/** Opens Clone on an image whose LoRA isn't installed yet. */
async function openClone(page: Page) {
  await civitaiPictures(page);
  // Installing needs studio-agent beside Radiance, which these tests run without.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  // No fixture model takes the image's base.
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const m of body.data) if (m.id === "fixture-cold") m.loraBases = ["Flux.1 D"];
    await route.fulfill({ response, json: body });
  });
  await page.route("**/api/plugins/civitai/media/*/import", (route) => route.abort());
  const run = { id: 1, media: 9, kind: "image", model: "fixture-cold", loras: ["ink-wash"] };
  let items: object[] = [];
  await page.route("**/api/plugins/civitai/runs", (route) => {
    if (route.request().method() === "POST") items = [{ ...run, createdAt: 1 }];
    return route.fulfill({ json: { items } });
  });
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  await expect(civitaiViewer(page)).toBeAttached();
  // Its choices give way to Clone once what the picture used is read.
  const recreate = page
    .locator("[data-chrome]")
    .getByRole("toolbar")
    .getByRole("button", { name: "Recreate", exact: true });
  await expect(recreate).not.toHaveAttribute("aria-haspopup", /.*/);
  await recreate.click();
  return sheet(page, "Clone");
}

const asksToRun = (page: Page) =>
  page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/api/plugins/civitai/runs"),
  );

test("Clone installs the LoRA an image needs and starts it once that lands @shared", async ({
  page,
}) => {
  const clone = await openClone(page);
  await expect(clone.getByRole("switch", { name: "Ink Wash" })).toBeChecked();
  await expect(clone.getByText("Installs first")).toBeVisible();
  const asked = asksToRun(page);
  await clone.getByRole("button", { name: "Generate When Ready", exact: true }).click();
  expect((await asked).postDataJSON()).toMatchObject({
    kind: "image",
    loras: [{ version: 70, strength: 0.8 }],
    media: 9,
    model: "fixture-cold",
    request: { prompt: "a heron in ink wash" },
  });
  await expect(clone).toBeHidden();
  if (isPhone(page)) await page.getByRole("button", { name: "Details", exact: true }).click();
  await expect(page.getByText("Starts once its LoRA installs").first()).toBeVisible();
});

test("Clone puts a character in the subject's place @shared", async ({ page }) => {
  await page.route("**/api/characters", (route) =>
    route.fulfill({ json: [{ id: 1, name: "Mara", appearance: "a tall woman" }] }),
  );
  await page.route("**/api/assistant", (route) =>
    route.fulfill({ json: { action: "recreate", patch: { prompt: "a tall woman in ink wash" } } }),
  );
  const clone = await openClone(page);
  await clone.getByRole("button", { name: /Character/ }).click();
  await page.getByRole("option", { name: "Mara", exact: true }).click();
  const asked = asksToRun(page);
  await clone.getByRole("button", { name: "Generate When Ready", exact: true }).click();
  expect((await asked).postDataJSON()).toMatchObject({
    request: { prompt: "a tall woman in ink wash" },
  });
});

test("A Clone still being sent doesn't close the next one @shared", async ({ page }) => {
  const clone = await openClone(page);
  await expect(clone.getByText("Installs first")).toBeVisible();
  const sending = await holdFirst(page, (url) => url.pathname === "/api/plugins/civitai/runs", {
    items: [],
  });
  await clone.getByRole("button", { name: "Generate When Ready", exact: true }).click();
  await sending.asked;
  await clone.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(clone).toBeHidden();
  await page
    .locator("[data-chrome]")
    .getByRole("toolbar")
    .getByRole("button", { name: "Recreate", exact: true })
    .click();
  await expect(clone).toBeVisible();
  await sending.answer();
  await expect(page.getByText("Starts once its LoRA installs", { exact: true })).toBeVisible();
  await expect(clone).toBeVisible();
});
