// The References picker and the chosen references under the prompt.
import type { APIRequestContext, Locator, Page } from "@playwright/test";

import { expect, generate, open, test, unique, upload } from "./fixtures";
import { pick, viewerAction, viewerReady } from "./helpers";

/** Picks the composer's model by name. */
async function useModel(page: Page, current: RegExp, name: string) {
  await page
    .getByRole("group", { name: "Generation Inputs", exact: true })
    .getByRole("button", { name: current })
    .click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill(name);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
}

/**
 * Opens References on Fixture Inpaint, which takes two pictures, searched to three of the spec's
 * own, so another spec's arriving can't move the tiles under a tap.
 */
async function inpaintPictures(page: Page, request: APIRequestContext) {
  const name = unique("Reference");
  await generate(request, { prompt: name, count: 3 });
  await open(page, "/create");
  await useModel(page, /Fixture Image/, "Fixture Inpaint");
  await page.getByRole("button", { name: "References", exact: true }).click();
  await page.getByRole("textbox", { name: "Search References", exact: true }).fill(name);
  const pictures = page.getByRole("group", { name: "Pictures", exact: true });
  const tiles = pictures.locator("button[data-index]");
  await expect(tiles).toHaveCount(3);
  return { pictures, tiles };
}

const centre = async (l: Locator) => {
  const box = (await l.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

test("Shift picks a run of references up to the model's slots, numbered @shared", async ({
  page,
  request,
}) => {
  const { pictures, tiles } = await inpaintPictures(page, request);
  await tiles.nth(0).click();
  await tiles.nth(2).click({ modifiers: ["Shift"] });
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(2);
  await expect(tiles.nth(1)).toContainText("2");
  // Every slot is filled, so the rest wait, greyed, until one is taken back.
  await expect(tiles.nth(2)).toHaveAttribute("aria-disabled", "true");
  await tiles.nth(2).click({ force: true });
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(2);
  await tiles.nth(1).click();
  await expect(tiles.nth(2)).not.toHaveAttribute("aria-disabled", "true");
});

test("Dragging across tiles picks each one swept @shared", async ({ page, request }) => {
  const { pictures, tiles } = await inpaintPictures(page, request);
  const from = await centre(tiles.nth(0)),
    to = await centre(tiles.nth(1));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(0);
  await page.mouse.up();
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(2);
});

test("A tile's corner button previews a choice without picking it", async ({ page, request }) => {
  const { pictures } = await inpaintPictures(page, request);
  // Safari leaves focus where it was on a click, here in the picker's search: Escape still closes
  // the viewer alone.
  await page.getByRole("textbox", { name: "Search References", exact: true }).focus();
  await pictures
    .getByRole("button", { name: /^Preview / })
    .first()
    .dispatchEvent("click");
  // The cut-down viewer opens over the picker, which stays open beneath it once it closes.
  const viewer = page.getByRole("dialog", { name: "Viewer", exact: true });
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(pictures.getByRole("button", { name: /^Preview / }).first()).toBeVisible();
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(0);
});

test("The chosen references reorder under the prompt and open in the viewer @shared", async ({
  page,
  request,
}) => {
  const { tiles } = await inpaintPictures(page, request);
  await tiles.nth(0).click();
  await tiles.nth(1).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Escape");
  const strip = page.getByRole("group", { name: "Chosen References", exact: true });
  const thumbs = strip.getByRole("button", { name: /^Preview / });
  await expect(thumbs).toHaveCount(2);
  const order = () =>
    thumbs.locator("img").evaluateAll((all) => all.map((i) => (i as HTMLImageElement).src));
  const [first, second] = await order();
  await thumbs.nth(0).focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(order).toEqual([second, first]);
  // Dragged by the mouse, one follows the pointer and takes its new place once let go.
  const from = await centre(thumbs.nth(1)),
    to = await centre(thumbs.nth(0));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(order).toEqual([first, second]);
  await strip.getByRole("button", { name: "Remove Reference 2", exact: true }).click();
  await expect(thumbs).toHaveCount(1);
  await thumbs.first().click();
  await expect(page.getByRole("dialog", { name: "Viewer", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/create/);
});

test("Switching kind keeps each list built @shared", async ({ page }) => {
  await open(page, "/videos");
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill(unique("A harbour at dusk"));
  await useModel(page, /Fixture Video/, "Fixture Video Frames");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const frames = page.getByRole("group", { name: "Frames", exact: true });
  await expect(frames).toBeVisible();
  await frames.evaluate((el) => (el.dataset.kept = ""));
  // Its Rating filter counts among what the list shows.
  const counted = page.waitForRequest(/\/api\/gallery\/filters\?(.*&)?kind=audio/);
  await page
    .getByRole("radiogroup", { name: "Reference Type" })
    .getByRole("radio", { name: /^Song/ })
    .click({ force: true });
  await expect(page.getByRole("group", { name: "Songs", exact: true })).toBeVisible();
  await counted;
  await expect(frames).toBeHidden();
  await page
    .getByRole("radiogroup", { name: "Reference Type" })
    .getByRole("radio", { name: /^Frames/ })
    .click({ force: true });
  await expect(frames).toHaveAttribute("data-kept", "");
  await expect(
    page
      .getByRole("radiogroup", { name: "Reference Type" })
      .getByRole("radio", { name: /^Frames/ }),
  ).toHaveAccessibleName(/0 \/ 2/);
});

test("Edit in Composer drops the last draft's size for the picture's own shape @shared", async ({
  page,
  request,
}) => {
  const id = await upload(request, `${unique("Portrait")}.png`, [120, 90, 60]);
  await open(page, "/create");
  const size = () =>
    page
      .getByRole("group", { name: "Generation Inputs", exact: true })
      .getByRole("button", { name: "Size & Aspect", exact: true });
  await size().click();
  const picker = page.getByRole("dialog", { name: "Size & Aspect", exact: true });
  await picker.getByRole("button", { name: /^16:9/ }).click();
  await expect(size()).toContainText("16:9");
  await open(page, `/images/${id}`);
  await viewerReady(page);
  await viewerAction(page, "Edit");
  await pick(page, "Edit in Composer");
  // The upload is 384 × 512.
  await expect(size()).toContainText("Reference · 3:4");
});

test("A character is picked on any model, its pictures waiting for one that takes them @shared", async ({
  page,
  request,
}) => {
  const face = await upload(request, `${unique("Face")}.png`, [180, 120, 90]);
  const body = await upload(request, `${unique("Body")}.png`, [90, 120, 180]);
  const name = unique("Mara");
  const appearance = `${name}, a tall woman with short silver hair`;
  const created = await request.post("/api/characters", { data: { name, appearance, face, body } });
  expect(created.ok()).toBe(true);
  await open(page, "/create");
  // Fixture Cold takes no pictures, so it gets their appearance alone and the picker says so.
  await useModel(page, /Fixture Image/, "Fixture Cold");
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("walking along a beach");
  const chip = page.getByRole("button", { name: "Characters", exact: true });
  const picker = page.getByRole("dialog", { name: "Characters", exact: true });
  const tile = picker.getByRole("button", { name, exact: true });
  const note = picker.getByText("This model uses their description, not their pictures.", {
    exact: true,
  });
  const chosen = page
    .getByRole("group", { name: "Chosen References", exact: true })
    .getByRole("listitem");
  await chip.click();
  await tile.click();
  await expect(tile).toHaveAttribute("aria-pressed", "true");
  await expect(note).toBeVisible();
  await expect(prompt).toHaveValue(`${appearance}\n\nwalking along a beach`);
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(chosen).toHaveCount(0);

  await useModel(page, /Fixture Cold/, "Fixture Inpaint");
  await expect(chosen).toHaveCount(2);
  await chip.click();
  await expect(tile).toHaveAttribute("aria-pressed", "true");
  await expect(note).toBeHidden();
  // Taken out, it takes its words and pictures and leaves what was typed.
  await tile.click();
  await expect(tile).toHaveAttribute("aria-pressed", "false");
  await expect(prompt).toHaveValue("walking along a beach");
  await expect(chosen).toHaveCount(0);
});
