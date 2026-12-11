import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, isPhone, open, test, unique, upload } from "../fixtures";
import { action, chooseView, pick, searchGallery, viewerReady } from "./helpers";

type Comparison = { id: number; winnerId?: number };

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

/** Lists the account's comparisons narrowed to `text`. */
async function listComparisons(page: Page, text: string) {
  await open(page, "/images");
  await chooseView(page, "Comparisons");
  await searchGallery(page, text);
}

const card = (page: Page, title: string) =>
  page.getByRole("button", { name: new RegExp(`^${title}`) });
const filter = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });
const heading = (page: Page, title: string) => page.getByRole("heading", { name: title, level: 1 });

test("A comparison opens from its card, and Back returns to the list @shared", async ({
  page,
  request,
}) => {
  const title = unique("Garden Study");
  const id = await compare(request, title, [
    await upload(request, "Backlit.png", [180, 120, 60]),
    await upload(request, "Overcast.png", [90, 110, 130]),
  ]);
  await listComparisons(page, title);
  await card(page, title).click();
  await expect(page).toHaveURL(new RegExp(`/compare/${id}$`));
  await expect(heading(page, title)).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
});

test("Number keys pick the winner, and again clears it", async ({ page, request }) => {
  const title = unique("Harbour Pair");
  const [first] = (await generate(request, { prompt: unique("A red buoy"), seed: 5 })).results;
  const [second] = (await generate(request, { prompt: unique("A blue buoy"), seed: 6 })).results;
  const id = await compare(request, title, [first!, second!]);
  await open(page, `/compare/${id}`);
  // Desktop shows the sides side by side; phones choose their layout from More.
  if (!isPhone(page))
    await expect(page.getByRole("radio", { name: "Side by Side", exact: true })).toBeChecked();
  await expect(heading(page, title)).toBeVisible();
  await page.keyboard.press("2");
  await expect.poll(async () => (await read(request, id)).winnerId).toBe(second);
  await expect(page.getByText("2 Variants · Winner Picked")).toBeVisible();
  await page.keyboard.press("2");
  await expect.poll(async () => (await read(request, id)).winnerId).toBeUndefined();
});

test("A comparison with a starred variant is found by the Liked filter @shared", async ({
  page,
  request,
}) => {
  const title = unique("Orchard Pair");
  const first = await upload(request, "Windfall.png", [200, 90, 60]);
  const second = await upload(request, "Blossom.png", [230, 180, 200]);
  await compare(request, title, [first, second]);
  await listComparisons(page, title);
  await filter(page, "Liked").click({ force: true });
  await expect(page.getByText("No comparisons match.")).toBeVisible();
  const picked = await request.put(`/api/media/${first}/verdict`, { data: { verdict: "star" } });
  expect(picked.ok()).toBe(true);
  await listComparisons(page, title);
  await filter(page, "Liked").click({ force: true });
  await expect(card(page, title)).toBeVisible();
  await filter(page, "Disliked").click({ force: true });
  await expect(page.getByText("No comparisons match.")).toBeVisible();
});

test("Split shows two variants to compare @shared", async ({ page, request }) => {
  const title = unique("Three Lights");
  const ids = [];
  for (const [index, colour] of [
    [200, 80, 40],
    [40, 160, 90],
    [60, 90, 200],
  ].entries())
    ids.push(await upload(request, `Light ${index}.png`, colour));
  const id = await compare(request, title, ids);
  await open(page, `/compare/${id}`);
  await page.getByRole("radio", { name: "Split", exact: true }).click({ force: true });
  await expect(page.getByRole("radio", { name: "Split", exact: true })).toBeChecked();
  await expect(page.getByRole("slider")).toBeVisible();
});

// Parity gap: the layout is not remembered across reloads.
test.fixme("The layout is remembered", async ({ page, request }) => {
  const id = await compare(request, unique("Two Lights"), [
    await upload(request, "Light A.png", [200, 80, 40]),
    await upload(request, "Light B.png", [40, 160, 90]),
  ]);
  await open(page, `/compare/${id}`);
  await page.getByRole("radio", { name: "Split", exact: true }).click({ force: true });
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
  await open(page, `/compare/${id}`);
  await page.getByRole("button", { name: "More", exact: true }).first().click();
  await pick(page, "Archive");
  await expect(page).toHaveURL(/\/images$/);
  await expect
    .poll(async () => (await read(request, id)) as { archivedAt?: number })
    .toHaveProperty("archivedAt");
  await listComparisons(page, title);
  await filter(page, "Archived").click({ force: true });
  // The search is debounced; until it applies the list holds every archived comparison.
  await expect(card(page, title)).toBeVisible();
  await expect(page.getByRole("button", { name: "More", exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Restore");
  await expect(page.getByText("No comparisons match.")).toBeVisible();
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
  await open(page, `/compare/${id}`);
  await page.getByRole("button", { name: "More", exact: true }).first().click();
  await pick(page, "Compare in Composer");
  await expect(page).toHaveURL(/\/create$/);
});

test("Compare Again runs every variant afresh as a new comparison", async ({ page, request }) => {
  const response = await request.post("/api/plugins/compare/comparisons", {
    data: {
      prompt: unique("A tin robot"),
      vary: { axis: "seed", base: { kind: "image", model: "fixture-image" }, values: [7, 8] },
    },
  });
  const { id } = (await response.json()) as { id: number };
  await open(page, `/compare/${id}`);
  await page.getByRole("button", { name: "More", exact: true }).first().click();
  await pick(page, "Compare Again");
  await expect(page).toHaveURL(/\/compare\/\d+$/);
  await expect(page).not.toHaveURL(new RegExp(`/compare/${id}$`));
});

// Parity gap: a comparison made again does not link back to its source, and a comparison has no
// Show in Gallery for the results it made.
test.fixme("A comparison links to its source and shows its results in the gallery", async ({
  page,
  request,
}) => {
  const response = await request.post("/api/plugins/compare/comparisons", {
    data: {
      prompt: unique("A glass lantern"),
      vary: { axis: "seed", base: { kind: "image", model: "fixture-image" }, values: [3, 4] },
    },
  });
  const { id } = (await response.json()) as { id: number };
  await open(page, `/compare/${id}`);
  await page.getByRole("link", { name: "Show in Gallery", exact: true }).click();
});

test("A compared result's Details open its comparison", async ({ page, request }) => {
  const title = unique("Kite Pair");
  const [first] = (await generate(request, { prompt: unique("A teal kite"), seed: 9 })).results;
  const [second] = (await generate(request, { prompt: unique("A red kite"), seed: 9 })).results;
  const id = await compare(request, title, [first!, second!]);
  await open(page, `/images/${first}`);
  await viewerReady(page);
  const openComparison = page.getByRole("button", { name: "Open Comparison", exact: true });
  // Desktop keeps the Details panel open between viewers, so Details may close it.
  await expect(async () => {
    if (!(await openComparison.isVisible())) {
      if (isPhone(page)) {
        await action(page, "More").click();
        await pick(page, "Details");
      } else await action(page, "Details").click();
    }
    await expect(openComparison).toBeVisible({ timeout: 1_500 });
  }).toPass();
  // A phone's sheet slides up, so an early tap can miss.
  await expect(async () => {
    await openComparison.click({ timeout: 2_000 });
    await expect(page).toHaveURL(new RegExp(`/compare/${id}$`), { timeout: 1_500 });
  }).toPass();
  await expect(page.getByText(/ 2 Variants · /)).toBeVisible();
});

// Parity gap: the comparison has no Back to Result, and Back always returns to the gallery.
test.fixme("Back from a comparison opened from a result returns to the result", async ({
  page,
}) => {
  await open(page, "/images");
  await page.getByRole("link", { name: "Back to Result", exact: true }).click();
});

test.describe(() => {
  // Once Studio's service worker takes the page, WebKit sends its requests past `page.route`.
  test.use({ serviceWorkers: "block" });

  // A real failure would join the shared account's failed queue, which other specs count.
  test("Retry runs a failed variant again in its place @shared", async ({ page, request }) => {
    const id = await compare(request, unique("Lamp Pair"), [
      await upload(request, "Lamp A.png", [200, 160, 40]),
      await upload(request, "Lamp B.png", [40, 60, 200]),
    ]);
    const path = `/api/plugins/compare/comparisons/${id}`;
    await page.route(`**${path}`, async (route) => {
      const comparison = await (await route.fetch()).json();
      comparison.variants[1] = {
        ...comparison.variants[1],
        error: "The model ran out of memory.",
        media: [],
        status: "failed",
      };
      await route.fulfill({ json: { ...comparison, status: "failed" } });
    });
    const retried = page.waitForRequest(
      (sent) => sent.method() === "POST" && sent.url().endsWith(`${path}/variants/1/retry`),
    );
    await page.route(`**${path}/variants/1/retry`, (route) =>
      route.fulfill({ status: 202, json: { id, jobIds: [1] } }),
    );
    await open(page, `/compare/${id}`);
    await expect(page.getByText("The model ran out of memory.")).toBeVisible();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await retried;
  });
});

test("Comparisons search their variants' names and sort by how many they hold @shared", async ({
  page,
  request,
}) => {
  const word = unique("Teapot");
  const label = unique("Glazed");
  const run = async (title: string, labels: string[]) => {
    const response = await request.post("/api/plugins/compare/comparisons", {
      data: {
        prompt: unique("A teapot"),
        title,
        variants: labels.map((each, index) => ({
          kind: "image",
          label: each,
          model: "fixture-image",
          settings: { seed: index + 1 },
        })),
      },
    });
    expect(response.ok()).toBe(true);
  };
  await run(`${word} Small`, [label, "Plain"]);
  await run(`${word} Large`, ["Matte", "Plain", "Speckled"]);
  await listComparisons(page, label);
  const cards = page.getByRole("button", { name: new RegExp(`^${word} `) });
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("Small");
  await searchGallery(page, word);
  await expect(cards).toHaveCount(2);
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Most Variants");
  await page.keyboard.press("Escape");
  await expect(cards.first()).toContainText("Large");
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Fewest Variants");
  await page.keyboard.press("Escape");
  await expect(cards.first()).toContainText("Small");
  // The choice is remembered for the account; put it back for the other specs.
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Newest First");
  await page.keyboard.press("Escape");
});

test("The comparison search and filter survive a reload @shared", async ({ page }) => {
  const title = unique("Reload Pair");
  await listComparisons(page, title);
  await filter(page, "Archived").click({ force: true });
  await expect(page).toHaveURL(/show=archived/);
  await expect(page).toHaveURL(new RegExp(`q=${title.replaceAll(" ", "(%20|\\+)")}`));
  await page.reload();
  await expect(filter(page, "Archived")).toBeChecked();
  await expect(page.getByRole("searchbox", { name: /Search/ })).toHaveValue(title);
});
