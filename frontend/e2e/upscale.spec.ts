import type { Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { displayButton, pick, tile, viewerReady } from "./helpers";

const upscaleMenu = (page: Page) => page.locator('[data-menu="upscale"]');

/** Picks `name` in the Upscale menu, a version (ticked) or an action. A mouse moving into the menu can read to Kobalte as leaving it, so phones tap. */
async function pickInMenu(page: Page, name: string | RegExp, version = false) {
  await upscaleMenu(page).click();
  const entry = page
    .getByRole("menu")
    .getByRole(version ? "menuitemradio" : "menuitem", { name, exact: typeof name === "string" });
  await (isPhone(page) ? entry.tap() : entry.click());
}

/** The file the open item's slide shows. */
const shownFile = (page: Page) =>
  page.locator(".pswp__item:not([aria-hidden='true']) .pswp__img:not(.pswp__img--placeholder)");

test("An item shows its chosen upscale, compares it and recreates it from the Upscale menu", async ({
  page,
  request,
}) => {
  const [image] = (await generate(request, { prompt: unique("A twice upscaled pier") })).results;
  const upscale = (model: string) =>
    generate(request, { scale: 2 }, "done", { kind: "upscale", model, parentId: image! });
  await upscale("fixture-imagesr");
  await upscale("fixture-seedvr2");
  const upscales = async () =>
    (await (await request.get(`/api/media/${image}/upscales`)).json()) as {
      id: number;
      model: string;
    }[];
  const [seedvr, imagesr] = await upscales();
  expect([seedvr!.model, imagesr!.model]).toEqual(["fixture-seedvr2", "fixture-imagesr"]);

  // The latest upscale shows by default and is ticked.
  await open(page, `/images/${image}`);
  await viewerReady(page);
  await expect(shownFile(page)).toHaveAttribute("src", new RegExp(`/api/media/${seedvr!.id}/file`));
  await upscaleMenu(page).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Fixture SeedVR2", exact: true, checked: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitemradio", { name: "Original", exact: true, checked: false }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  // Picking another shows it in place and survives a reload.
  await pickInMenu(page, "Fixture ImageSR", true);
  await expect(shownFile(page)).toHaveAttribute(
    "src",
    new RegExp(`/api/media/${imagesr!.id}/file`),
  );
  await open(page, `/images/${image}`);
  await viewerReady(page);
  await expect(shownFile(page)).toHaveAttribute(
    "src",
    new RegExp(`/api/media/${imagesr!.id}/file`),
  );

  await pickInMenu(page, "Compare");
  const compare = page.getByRole("dialog", { name: "Compare Upscale", exact: true });
  // The original sits left of the shown upscale, and either side takes any other.
  const side = (name: string) => compare.getByRole("button", { name: new RegExp(`^${name}`) });
  // Each names its upscaler, standing in for its side's label, with its size where there is room:
  // a phone's two sides show the name whole and the size in the list.
  const sized = isPhone(page) ? "$" : " · \\d+ × \\d+";
  await expect(side("Left Side")).toHaveText(new RegExp(`^Original${sized}`));
  await expect(side("Right Side")).toHaveText(new RegExp(`^Fixture ImageSR${sized}`));
  await expect(compare.getByText(/^Fixture ImageSR/)).toHaveCount(1);
  await side("Left Side").click();
  const other = page.getByRole("option", { name: /^Fixture SeedVR2/ });
  await expect(other).toContainText(/\d+ × \d+/);
  await (isPhone(page) ? other.tap() : other.click());
  await expect(side("Left Side")).toHaveText(new RegExp(`^Fixture SeedVR2${sized}`));
  await expect(compare.locator(`img[src*="/api/media/${seedvr!.id}/file"]`)).toBeVisible();
  await compare.getByRole("button", { name: "Close", exact: true }).click();
  await expect(compare).toHaveCount(0);
  // Closing leaves the viewer on what it showed, whatever the sides picked.
  await expect(shownFile(page)).toHaveAttribute(
    "src",
    new RegExp(`/api/media/${imagesr!.id}/file`),
  );

  // Run Again runs the shown one again, and its result shows.
  await pickInMenu(page, "Run Again");
  await expect.poll(async () => (await upscales()).length).toBe(3);
  const [again] = await upscales();
  expect(again!.model).toBe("fixture-imagesr");
  await expect(shownFile(page)).toHaveAttribute("src", new RegExp(`/api/media/${again!.id}/file`));

  await pickInMenu(page, "Original", true);
  await expect(shownFile(page)).toHaveAttribute("src", new RegExp(`/api/media/${image}/file`));
  await pickInMenu(page, "Compare");
  await expect(compare.getByRole("slider", { name: "Divider" })).toBeVisible();
  // A mouse zooms both sides by the buttons between their names; phones pinch.
  if (!isPhone(page)) {
    await compare.getByRole("button", { name: "Zoom In", exact: true }).click();
    await expect(compare.getByRole("button", { name: "Fit", exact: true })).toHaveText("150%");
    await compare.getByRole("button", { name: "Fit", exact: true }).click();
    await expect(compare.getByRole("button", { name: "Fit", exact: true })).toHaveText("100%");
  }
  await compare.getByRole("button", { name: "Close", exact: true }).click();
  await expect(compare).toHaveCount(0);
  await expect(shownFile(page)).toHaveAttribute("src", new RegExp(`/api/media/${image}/file`));
  await upscaleMenu(page).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Original", exact: true, checked: true }),
  ).toBeVisible();
});

test("The viewer's Upscales dropdown and U switch between the original and its upscale @shared", async ({
  page,
  request,
}) => {
  const [image] = (await generate(request, { prompt: unique("A pier upscaled once") })).results;
  await generate(request, { scale: 2 }, "done", {
    kind: "upscale",
    model: "fixture-imagesr",
    parentId: image!,
  });
  const [upscale] = (await (await request.get(`/api/media/${image}/upscales`)).json()) as {
    id: number;
  }[];
  const original = new RegExp(`/api/media/${image}/file`);
  const upscaled = new RegExp(`/api/media/${upscale!.id}/file`);
  await open(page, `/images/${image}`);
  await viewerReady(page);
  await expect(shownFile(page)).toHaveAttribute("src", upscaled);

  const upscales = page.getByRole("button", { name: /^Upscales: / });
  const pick = async (name: string | RegExp) => {
    await upscales.click();
    const entry = page.getByRole("menuitemradio", { name, exact: typeof name === "string" });
    await (isPhone(page) ? entry.tap() : entry.click());
  };
  await expect(upscales).toHaveText("Fixture ImageSR");
  await pick("Original");
  await expect(shownFile(page)).toHaveAttribute("src", original);
  // The dropdown stays for an item showing its original, which it names.
  await expect(upscales).toHaveText("Original");
  await pick("Fixture ImageSR");
  await expect(shownFile(page)).toHaveAttribute("src", upscaled);

  await page.keyboard.press("u");
  await expect(shownFile(page)).toHaveAttribute("src", original);
  await page.keyboard.press("u");
  await expect(shownFile(page)).toHaveAttribute("src", upscaled);
});

test("Switching a clip's version stops it, and the other waits paused", async ({
  page,
  request,
}) => {
  const [clip] = (
    await generate(request, { prompt: unique("A clip that switches versions") }, "done", {
      kind: "video",
      model: "fixture-video",
    })
  ).results;
  await generate(request, { scale: 2 }, "done", {
    kind: "upscale",
    model: "fixture-seedvr2",
    parentId: clip!,
  });
  await open(page, `/videos/${clip}`);
  await viewerReady(page);
  // The open slide's video, and how many of the viewer's videos play.
  const state = () =>
    page.locator(".pswp video").evaluateAll((all: HTMLVideoElement[]) => {
      const shown = all.find((v) => !v.closest(".pswp__item[aria-hidden='true']"));
      return [shown?.src, shown?.paused, all.filter((v) => !v.paused).length];
    });
  await expect.poll(state).toEqual([expect.not.stringContaining(`/media/${clip}/`), false, 1]);

  await page.keyboard.press("u");
  await expect.poll(state).toEqual([expect.stringContaining(`/media/${clip}/`), true, 0]);
  // Play starts it as usual.
  await page.keyboard.press("Space");
  await expect.poll(state).toEqual([expect.stringContaining(`/media/${clip}/`), false, 1]);

  await page.getByRole("button", { name: /^Upscales: / }).click();
  const entry = page.getByRole("menuitemradio", { name: "Fixture SeedVR2", exact: true });
  await (isPhone(page) ? entry.tap() : entry.click());
  await expect.poll(state).toEqual([expect.not.stringContaining(`/media/${clip}/`), true, 0]);
});

test("A clip's Upscale menu offers only the sizes and upscalers that fit it", async ({
  page,
  request,
}) => {
  const [clip] = (
    await generate(request, { prompt: unique("A clip to upscale") }, "done", {
      kind: "video",
      model: "fixture-video",
    })
  ).results;
  await open(page, `/videos/${clip}`);
  await viewerReady(page);
  await upscaleMenu(page).click();
  const menu = page.getByRole("menu");
  // The 32×18 clip grows to at most 64 px a side on Fixture SeedVR2, so only 2× fits.
  await expect(menu.getByRole("menuitemradio", { name: "Largest", exact: true })).toContainText(
    "64 × 36",
  );
  await expect(menu.getByRole("menuitemradio", { name: "2×", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitemradio", { name: /^4×/ })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Fixture SeedVR2", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Fixture ImageSR", exact: true })).toHaveCount(0);
});

test("A clip no upscaler makes larger keeps Upscale, which says so", async ({ page, request }) => {
  const [clip] = (
    await generate(request, { prompt: unique("A clip already large") }, "done", {
      kind: "video",
      model: "fixture-video",
    })
  ).results;
  await page.route("**/api/upscale", async (route) => {
    const body = await (await route.fetch()).json();
    for (const e of body.engines ?? []) e.maxVideoSide = 40;
    await route.fulfill({ json: body });
  });
  await open(page, `/videos/${clip}`);
  await viewerReady(page);
  await upscaleMenu(page).click();
  await expect(
    page.getByRole("menuitem", { name: "Already at the Largest Size", exact: true }),
  ).toBeDisabled();
});

test("Choose… upscales an item once on each model ticked", async ({ page, request }) => {
  const [image] = (await generate(request, { prompt: unique("A pier upscaled twice at once") }))
    .results;
  await open(page, `/images/${image}`);
  await viewerReady(page);
  // Without an upscale there is nothing to compare or run again.
  await upscaleMenu(page).click();
  await expect(page.getByRole("menuitem", { name: "Choose…", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^(Compare|Run Again)$/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await pickInMenu(page, "Choose…");
  const dialog = page.getByRole("dialog", { name: "Choose Models", exact: true });
  const upscale = dialog.getByRole("button", { name: "Upscale", exact: true });
  await expect(upscale).toBeDisabled();
  await dialog.getByText("Fixture ImageSR", { exact: true }).click();
  await dialog.getByText("Fixture SeedVR2", { exact: true }).click();
  await upscale.click();
  await expect(dialog).toBeHidden();
  const models = async () =>
    ((await (await request.get(`/api/media/${image}/upscales`)).json()) as { model: string }[])
      .map((u) => u.model)
      .sort();
  await expect.poll(models).toEqual(["fixture-imagesr", "fixture-seedvr2"]);
});

test("All Models upscales an item once on every model", async ({ page, request }) => {
  const [image] = (await generate(request, { prompt: unique("A pier upscaled every way") }))
    .results;
  await open(page, `/images/${image}`);
  await viewerReady(page);
  await pickInMenu(page, "All Models");
  const models = async () =>
    ((await (await request.get(`/api/media/${image}/upscales`)).json()) as { model: string }[])
      .map((u) => u.model)
      .sort();
  await expect.poll(models).toEqual(expect.arrayContaining(["fixture-imagesr", "fixture-seedvr2"]));
  // Each ran once.
  const ran = await models();
  expect(new Set(ran).size).toBe(ran.length);
});

test("Upscales as Items lists an upscale as a tile of its own", async ({ page, request }) => {
  const [image] = (await generate(request, { prompt: unique("A pier listed twice") })).results;
  const { results } = await generate(request, { scale: 2 }, "done", {
    kind: "upscale",
    model: "fixture-imagesr",
    parentId: image!,
  });
  await open(page, "/images");
  await expect(tile(page, image!)).toBeVisible();
  await expect(tile(page, results[0]!)).toHaveCount(0);
  await displayButton(page).click();
  await pick(page, "Upscales as Items");
  await page.keyboard.press("Escape");
  await expect(tile(page, results[0]!)).toBeVisible();
  await expect(tile(page, image!)).toBeVisible();
});
