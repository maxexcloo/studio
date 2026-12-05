import { randomUUID } from "node:crypto";

import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, test, upload } from "./fixtures";

const unique = (words: string) => `${words} ${randomUUID().slice(0, 8)}`;
const phone = (page: Page) => (page.viewportSize()?.width ?? 0) < 600;

type Comparison = { id: number; rating: string; winnerId?: number };

/** Compares images as they are; each side is named by its model and letter. */
async function compare(api: APIRequestContext, title: string, mediaIds: number[]) {
  const response = await api.post("/api/plugins/compare/comparisons", {
    data: { title, mediaIds },
  });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { id: number }).id;
}

const read = async (api: APIRequestContext, id: number) =>
  (await (await api.get(`/api/plugins/compare/comparisons/${id}`)).json()) as Comparison;

const layout = (page: Page, name: string) =>
  page.getByRole("radiogroup", { name: "Compare Layout" }).getByText(name, { exact: true });

test("Comparisons return to the opened card in the filtered list @shared", async ({
  page,
  request,
}) => {
  const title = unique("Garden Study");
  const id = await compare(request, title, [
    await upload(request, "Backlit.png", [180, 120, 60]),
    await upload(request, "Overcast.png", [90, 110, 130]),
  ]);
  await page.goto(`/images/comparisons?q=${encodeURIComponent(title)}`);
  const card = page.getByRole("button", { name: `Open Comparison: ${title}`, exact: true });
  await card.click();
  await expect(page).toHaveURL(new RegExp(`/compare/${id}$`));
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "Back to Comparisons", exact: true }).click();
  await expect(page).toHaveURL(/\/images\/comparisons\?q=/);
  await expect(card).toBeFocused();
  await card.click();
  await page.goBack();
  await expect(card).toBeFocused();
});

test("Number keys pick the winner, which likes it, and again clears it", async ({
  page,
  request,
}) => {
  const title = unique("Harbour Pair");
  const [first] = (await generate(request, { prompt: unique("A red buoy"), seed: 5 })).results;
  const [second] = (await generate(request, { prompt: unique("A blue buoy"), seed: 6 })).results;
  const id = await compare(request, title, [first!, second!]);
  await page.goto(`/compare/${id}`);
  // Phones scroll through the sides; desktop shows them side by side.
  await expect(
    page.getByRole("radio", { name: phone(page) ? "Scroll" : "Side by Side", exact: true }),
  ).toBeChecked();
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await page.keyboard.press("2");
  const clear = page.getByRole("button", { name: "Clear Winner Fixture Image B", exact: true });
  await expect(clear).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await read(request, id)).winnerId).toBe(second);
  const media = await (await request.get(`/api/media/${second}`)).json();
  expect(media.verdict).toBe("like");
  await expect(page.getByText("2 Variants · Winner Picked")).toBeVisible();
  await page.keyboard.press("2");
  await expect(
    page.getByRole("button", { name: "Pick Fixture Image B as Winner", exact: true }),
  ).toBeVisible();
  await expect.poll(async () => (await read(request, id)).winnerId).toBeUndefined();
});

test("The layout is remembered and Split chooses its pair from the images", async ({
  page,
  request,
}) => {
  const title = unique("Three Lights");
  const ids = [];
  for (const [index, colour] of [
    [200, 80, 40],
    [40, 160, 90],
    [60, 90, 200],
  ].entries())
    ids.push(await upload(request, `Light ${index}.png`, colour));
  const id = await compare(request, title, ids);
  await page.goto(`/compare/${id}`);
  await layout(page, "Split").click();
  await expect(page.getByRole("slider", { name: "Comparison Position" })).toBeVisible();
  const second = page.getByRole("combobox", { name: "Second Variant", exact: true });
  await expect(second).toHaveValue("Variant B");
  await second.click();
  await page.getByRole("option", { name: "Variant C", exact: true }).click();
  await expect(second).toHaveValue("Variant C");
  // The pair's check selects its side, which the dock acts on.
  await page.getByRole("button", { name: "Show Variant C", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Pick Variant C as Winner", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByRole("radio", { name: "Split", exact: true })).toBeChecked();
});

test("Archive moves a comparison to the archive, and Restore brings it back @shared", async ({
  page,
  request,
}) => {
  const title = unique("Spare Pair");
  const id = await compare(request, title, [
    await upload(request, "Spare A.png", [20, 20, 20]),
    await upload(request, "Spare B.png", [220, 220, 220]),
  ]);
  await page.goto(`/compare/${id}`);
  await page.getByRole("button", { name: "Comparison Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
  await expect(page.getByText("2 Variants · Archived")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pick / })).toHaveCount(0);
  await page.goto(`/images/comparisons?archived=true&q=${encodeURIComponent(title)}`);
  await page.getByRole("button", { name: `Actions for ${title}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Restore", exact: true }).click();
  await expect(page.getByText("No matches.")).toBeVisible();
  expect((await read(request, id)) as { archivedAt?: number }).not.toHaveProperty("archivedAt");
});

test("Compare in Composer stages the comparison along the axis its variants vary @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A copper fox");
  const response = await request.post("/api/plugins/compare/comparisons", {
    data: {
      prompt,
      vary: { axis: "seed", base: { kind: "image", model: "fixture-image" }, values: [1, 2, 3] },
    },
  });
  const { id } = (await response.json()) as { id: number };
  await page.goto(`/compare/${id}`);
  await page.getByRole("button", { name: "Comparison Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Compare in Composer", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
  await expect(page.getByRole("button", { name: "Compare · 3", exact: true })).toBeVisible();
});

test("Compare Again runs every variant afresh as a new comparison", async ({ page, request }) => {
  const prompt = unique("A tin robot");
  const response = await request.post("/api/plugins/compare/comparisons", {
    data: {
      prompt,
      vary: { axis: "seed", base: { kind: "image", model: "fixture-image" }, values: [7, 8] },
    },
  });
  const { id } = (await response.json()) as { id: number };
  await page.goto(`/compare/${id}`);
  await page.getByRole("button", { name: "Comparison Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Compare Again", exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp(`/compare/${id}$`));
  await expect(page.getByRole("link", { name: "Source Comparison", exact: true })).toBeVisible();
  // The new run's media arrives as its jobs finish, without reloading.
  await expect(page.getByRole("button", { name: "Like Seed 7", exact: true })).toBeVisible();
});
