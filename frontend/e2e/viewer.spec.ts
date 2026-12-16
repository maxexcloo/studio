import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import {
  action,
  drag,
  closeViewer,
  pick,
  promptField,
  searchGallery,
  matching,
  swipe,
  tile,
  viewerAction,
  viewerReady,
} from "./helpers";

/** Opens a new result in the viewer once its actions show. */
async function view(page: Page, request: APIRequestContext) {
  const prompt = unique("A viewed jetty");
  const [media] = (await generate(request, { prompt })).results;
  await open(page, `/images/${media}`);
  await viewerReady(page);
  return { media: media!, prompt };
}

/** The prompts of every item whose prompt contains `text`. */
const prompts = async (request: APIRequestContext, text: string) =>
  (
    (await (await request.get(`/api/media?${new URLSearchParams({ q: text })}`)).json()) as {
      items: { prompt: string }[];
    }
  ).items.map((each) => each.prompt);

// Parity gap: Unverified: Fix and Run Again adds no searchable version in CI.
test.fixme("Report's reason fixes the image as a new version and hides the original", async ({
  page,
  request,
}) => {
  const { media, prompt } = await view(page, request);
  await action(page, "Report").click();
  const dialog = page.getByRole("dialog", { name: "Report", exact: true });
  await dialog.getByRole("radio", { name: "Hands", exact: true }).click();
  await dialog.getByRole("button", { name: "Fix and Run Again", exact: true }).click();
  await expect(dialog).toBeHidden();
  const read = async () => (await (await request.get(`/api/media/${media}`)).json()).verdict;
  await expect.poll(read).toBe("hide");
  await expect
    .poll(async () => prompts(request, "natural hands with five fingers"))
    .toContain(`${prompt}, natural hands with five fingers`);
});

test("R runs the shown image again and P recreates it in the composer @shared", async ({
  page,
  request,
}) => {
  const { prompt } = await view(page, request);
  const runs = async () =>
    (await (await request.get(`/api/media?${new URLSearchParams({ q: prompt })}`)).json()).items
      .length;
  expect(await runs()).toBe(1);
  await page.keyboard.press("r");
  await expect.poll(runs).toBe(2);
  await page.keyboard.press("p");
  await expect(page).toHaveURL(/\/create$/);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true }).first()).toHaveValue(
    prompt,
  );
});

test("Escape leaves the prompt, then closes the viewer @shared", async ({ page, request }) => {
  const { media, prompt } = await view(page, request);
  await action(page, "Prompt").click();
  const field = promptField(page);
  await field.fill(`${prompt} at dusk`);
  await page.keyboard.press("Escape");
  await expect(field).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
  // The details panel, when shown, closes first.
  await closeViewer(page);
  await expect(tile(page, media)).toBeFocused();
});

test("Share copies the prompt and the details @shared", async ({ context, page, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { prompt } = await view(page, request);
  const copy = async (name: string) => {
    await action(page, "Share").click();
    await pick(page, name);
    return page.evaluate(() => navigator.clipboard.readText());
  };
  await expect.poll(() => copy("Copy Prompt")).toBe(prompt);
  const copied = await copy("Copy Details");
  expect(copied.split("\n").slice(0, 2)).toEqual([
    prompt,
    expect.stringContaining("fixture-image"),
  ]);
});

// Parity gap: Unverified: the saved preset is not in the Library list by name.
test.fixme("Save as Preset… keeps the viewer open and adds the preset to the Library @shared", async ({
  page,
  request,
}) => {
  await view(page, request);
  const name = unique("Jetty preset");
  await action(page, "Recreate").click();
  await pick(page, "Save as Preset…");
  const dialog = page.getByRole("dialog", { name: "Save as Preset", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(action(page, "Recreate")).toBeVisible();
  await expect
    .poll(async () =>
      (await (await request.get("/api/plugins/library/items/presets")).text()).includes(name),
    )
    .toBe(true);
});

test("Chat About This starts a chat draft that names the image", async ({ page, request }) => {
  await view(page, request);
  await viewerAction(page, "Chat About This");
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).not.toHaveValue("");
});

test("The prompt field runs the viewer's edited prompt @shared", async ({ page, request }) => {
  const { prompt } = await view(page, request);
  await action(page, "Prompt").click();
  const edited = `${prompt} at dusk`;
  const field = promptField(page);
  await field.fill(edited);
  await action(page, "Generate").click();
  await expect.poll(async () => prompts(request, edited)).toContain(edited);
});

test.fixme("Edit's Model is remembered across items", async ({ page, request, browserName }) => {
  // The composer behind the viewer has an Edit of its own, so the bar's is found by its menu.
  const edit = page.locator('[data-menu="edit"]');
  const model = page.getByRole("menuitemradio", { name: "Fixture Inpaint", exact: true });
  const prompt = unique("A remembered jetty");
  await generate(request, { prompt, count: 2 });
  const [first, second] = await matching(request, prompt);
  await open(page, "/images");
  await searchGallery(page, prompt);
  await tile(page, first!).click();
  await viewerReady(page);
  await edit.click();
  await pick(page, "Model");
  // A mouse moving into the submenu reads to Kobalte as leaving the menu, so phones tap.
  await (isPhone(page) ? model.tap() : model.click());
  await expect(model).toBeChecked();
  // Closing the menu steps history back, so the next item opens in the viewer rather than by a new load.
  await expect(async () => {
    if (await page.getByRole("menu").count()) await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  }).toPass();
  // Chromium phones swipe through touch input; elsewhere the arrow keys move.
  const next = () =>
    isPhone(page) && browserName === "chromium"
      ? swipe(page, true, page.viewportSize()!.height / 2)
      : page.keyboard.press("ArrowRight");
  await expect(async () => {
    if (!page.url().endsWith(`/images/${second}`)) await next();
    await expect(page).toHaveURL(new RegExp(`/images/${second}$`), { timeout: 1000 });
  }).toPass();
  await edit.click();
  await pick(page, "Model");
  await expect(model).toBeChecked();
});

test("The viewer counts every matching item, not only those loaded @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A counted reed");
  await generate(request, { prompt, count: 3 });
  const [first] = await matching(request, prompt);
  // One page of two that fails to continue, so the gallery has loaded fewer items than match.
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("cursor")) return route.fulfill({ status: 404, json: {} });
    if (!url.searchParams.has("ids")) url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });
  await open(page, "/images");
  await searchGallery(page, prompt);
  await expect(page.locator('[role="button"][data-id]')).toHaveCount(2);
  await tile(page, first!).click();
  await expect(page.getByRole("status", { name: "Current Result", exact: true })).toHaveText(
    "1 / 3",
  );
});

test("Arrow keys carry the viewer past the loaded pages @shared", async ({ page, request }) => {
  const prompt = unique("A paged reed");
  await generate(request, { prompt, count: 5 });
  const ids = await matching(request, prompt);
  expect(ids).toHaveLength(5);
  // Pages of two, and the gallery gets only the first, so the viewer pages in the rest.
  let paging = false;
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("cursor") && !paging) return route.fulfill({ status: 404, json: {} });
    if (!url.searchParams.has("ids")) url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });
  await open(page, "/images");
  await searchGallery(page, prompt);
  await expect(page.locator('[role="button"][data-id]')).toHaveCount(2);
  paging = true;
  await tile(page, ids[0]!).click();
  await viewerReady(page);
  for (const id of ids.slice(1)) {
    const at = new RegExp(`/images/${id}$`);
    // A step past the loaded end waits for the next page.
    await expect(async () => {
      if (!at.test(page.url())) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(at, { timeout: 1000 });
    }).toPass();
  }
});

test("Details has Edit in its header, and the title shows after saving @shared", async ({
  page,
  request,
}) => {
  await view(page, request);
  const title = unique("A named jetty");
  // Desktop opens with Details beside the media.
  const details = page.getByRole("complementary", { name: "Details", exact: true });
  await details.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Title & Notes", exact: true });
  await dialog.getByRole("textbox", { name: "Title", exact: true }).fill(title);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(details.getByText(title, { exact: true })).toBeVisible();
});

test("Compare shows the item's comparison, and choosing a side opens it alone @shared", async ({
  page,
  request,
}) => {
  const { results } = await generate(request, { prompt: unique("A compared quay"), count: 2 });
  const made = await request.post("/api/plugins/compare/comparisons", {
    data: { title: unique("Quay"), mediaIds: results },
  });
  expect(made.ok()).toBe(true);
  await open(page, `/images/${results[0]}`);
  await viewerReady(page);
  // Desktop opens with the strip.
  await page.getByRole("radio", { name: "Compare", exact: true }).click({ force: true });
  const sides = page.getByRole("button", { name: /^Show / });
  await expect(sides).toHaveCount(2);
  await sides.nth(1).click();
  await expect(page).toHaveURL(new RegExp(`/images/${results[1]}$`));
  await expect(sides).toHaveCount(0);
});

test("Phones show the thumbnail strip with the bars, and a thumbnail opens its item", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Desktop toggles the strip with Thumbnails");
  const { results } = await generate(request, { prompt: unique("A stripped quay"), count: 2 });
  await open(page, `/images/${results[0]}`);
  await viewerReady(page);
  await expect(page.getByRole("button", { name: "Thumbnails" })).toHaveCount(0);
  const show = page.getByRole("radiogroup", { name: "Show" });
  await show.getByRole("radio", { name: "Run", exact: true }).click({ force: true });
  // The thumbnails sit beside the switch, in the strip that holds it.
  const thumbs = show.locator("xpath=../..").getByRole("button");
  await expect(thumbs).toHaveCount(2);
  await thumbs.and(page.locator(":not([aria-current])")).click();
  await expect(page).toHaveURL(new RegExp(`/images/${results[1]}$`));
});

test("A drag down closes the viewer", async ({ page, request }) => {
  test.skip(!isPhone(page), "Desktop closes with Escape");
  await view(page, request);
  const { width, height } = page.viewportSize()!;
  await drag(page, [width / 2, height / 2], 0, 300);
  await expect(page).toHaveURL(/\/images$/);
});

test("Dragging the Details sheet's handle down closes it", async ({ page, request }) => {
  test.skip(!isPhone(page), "Desktop shows Details as a panel");
  await view(page, request);
  await action(page, "Details").click();
  const sheet = page.getByRole("dialog", { name: "Details", exact: true });
  await expect(sheet).toBeVisible();
  // A grab while it slides in would hold it there, so press once it has arrived.
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const box = (await sheet.getByRole("heading", { name: "Details" }).boundingBox())!;
  const y = box.y + box.height / 2;
  // Most of the way down, which closes it whatever the release speed.
  await drag(page, [box.x + box.width / 2, y], 0, page.viewportSize()!.height - 10 - y);
  await expect(sheet).toBeHidden();
});
