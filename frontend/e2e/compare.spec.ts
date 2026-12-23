import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, open, test, unique, upload } from "./fixtures";
import {
  action,
  chooseView,
  closeFilters,
  openFilters,
  pick,
  pickFilter,
  searchGallery,
  viewerReady,
} from "./helpers";

type Comparison = { id: number };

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
  page.getByRole("link", { name: new RegExp(`^${title}`) });
/** Picks a choice of the toolbar's Filters panel, or Use Default, and closes it. */
const filter = async (page: Page, name: string) => {
  const panel = await openFilters(page);
  if (name === "Use Default") await panel.getByRole("button", { name, exact: true }).click();
  else await pickFilter(panel, "Show", name);
  await closeFilters(panel);
};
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
  await expect(page).toHaveURL(new RegExp(`/compare/${id}(?:\\?|$)`));
  await expect(heading(page, title)).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/images(?:\?q=|$)/);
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
  await filter(page, "Liked");
  await expect(page.getByText("No comparisons match.")).toBeVisible();
  const picked = await request.put(`/api/media/${first}/verdict`, { data: { verdict: "star" } });
  expect(picked.ok()).toBe(true);
  await listComparisons(page, title);
  await filter(page, "Liked");
  await expect(card(page, title)).toBeVisible();
  await filter(page, "Disliked");
  await expect(page.getByText("No comparisons match.")).toBeVisible();
  await filter(page, "Use Default");
  await expect(card(page, title)).toBeVisible();
});

test("Like on a comparison's side shows it liked, and Undo Like takes it back", async ({
  page,
  request,
}) => {
  const title = unique("Harbour Pair");
  const id = await compare(request, title, [
    await upload(request, "Ebb.png", [40, 90, 140]),
    await upload(request, "Flood.png", [60, 140, 120]),
  ]);
  await open(page, `/compare/${id}`);
  const comparison = page.getByRole("dialog", { name: "Comparison", exact: true });
  await comparison.getByRole("button", { name: "Like", exact: true }).click();
  await comparison.getByRole("button", { name: "Undo Like", exact: true }).click();
  await expect(comparison.getByRole("button", { name: "Like", exact: true })).toBeVisible();
});

test("Pick Winner likes one side in place of an earlier pick and offers Iterate @shared", async ({
  page,
  request,
}) => {
  const first = await upload(request, "Dawn.png", [220, 150, 90]);
  const second = await upload(request, "Dusk.png", [70, 60, 140]);
  const id = await compare(request, unique("Sky Pair"), [first, second]);
  const verdicts = async () => {
    const c = (await read(request, id)) as Comparison & {
      winnerId?: number;
      variants: { media: { id: number; verdict: string }[] }[];
    };
    const sides = c.variants.flatMap((v) => v.media);
    return {
      winner: c.winnerId,
      liked: sides.filter((m) => m.verdict === "star").map((m) => m.id),
    };
  };
  // The same images make the same comparison, which would open on the last run's winner.
  await request.put(`/api/plugins/compare/comparisons/${id}/winner`, { data: { mediaId: null } });
  await open(page, `/compare/${id}`);
  const comparison = page.getByRole("dialog", { name: "Comparison", exact: true });
  const pickWinner = comparison.getByRole("button", { name: "Pick Winner", exact: true });
  await pickWinner.click();
  await expect(comparison.getByRole("button", { name: "Clear Winner", exact: true })).toBeVisible();
  const { winner } = await verdicts();
  await comparison.getByRole("button", { name: /^Select / }).click();
  await expect(pickWinner).toHaveAttribute("aria-pressed", "false");
  await pickWinner.click();
  const other = winner === first ? second : first;
  await expect.poll(verdicts).toEqual({ winner: other, liked: [other] });
  // The notification's action: in desktop's corner, in the comparison's header on a phone.
  await page.getByRole("button", { name: "Continue in Iterate", exact: true }).click();
  await expect(page).toHaveURL(/\/iterate$/);
});

test("Number keys pick the winner, and again or Clear Winner clears it @shared", async ({
  page,
  request,
}) => {
  const first = await upload(request, "Low Tide.png", [150, 170, 160]);
  const second = await upload(request, "High Tide.png", [40, 90, 130]);
  const id = await compare(request, unique("Tide Pair"), [first, second]);
  const winner = async () => ((await read(request, id)) as { winnerId?: number }).winnerId;
  // The same images make the same comparison, so a retry starts without the last run's pick.
  await request.put(`/api/plugins/compare/comparisons/${id}/winner`, { data: { mediaId: null } });
  await open(page, `/compare/${id}`);
  const comparison = page.getByRole("dialog", { name: "Comparison", exact: true });
  await expect(comparison.getByRole("button", { name: "Pick Winner", exact: true })).toBeVisible();
  // The page reads the pick back before a second press can clear it.
  const trophy = comparison.getByText("Winner", { exact: true });
  await page.keyboard.press("2");
  await expect(trophy).toBeVisible();
  expect(await winner()).toBe(second);
  await page.keyboard.press("2");
  await expect(trophy).toBeHidden();
  expect(await winner()).toBeUndefined();
  await page.keyboard.press("1");
  await comparison.getByRole("button", { name: "Clear Winner", exact: true }).click();
  await expect(trophy).toBeHidden();
  expect(await winner()).toBeUndefined();
});

test("Split shows the side picked in the grid against another, each chosen by its label @shared", async ({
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
  await open(page, `/compare/${id}`);
  const comparison = page.getByRole("dialog", { name: "Comparison", exact: true });
  const last = comparison.getByRole("button", { name: /^Select / }).last();
  const name = (await last.getAttribute("aria-label"))!.replace("Select ", "");
  await last.click();
  await page.getByRole("radio", { name: "Split", exact: true }).click({ force: true });
  await expect(page.getByRole("radio", { name: "Split", exact: true })).toBeChecked();
  await expect(page.getByRole("slider")).toBeVisible();
  await expect(comparison.getByRole("button", { name: /^Left Side/ })).toHaveText(name);
  // The right side offers every side but the left's.
  await comparison.getByRole("button", { name: /^Right Side/ }).click();
  await expect(page.getByRole("option")).toHaveCount(2);
  await expect(page.getByRole("option", { name, exact: true })).toHaveCount(0);
});

test("The layout is remembered @shared", async ({ page, request }) => {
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
  // The same images make the same comparison, which a retry would find under the last title.
  const shade = () => Math.floor(Math.random() * 256);
  const id = await compare(request, title, [
    await upload(request, "Spare A.png", [shade(), shade(), shade()]),
    await upload(request, "Spare B.png", [shade(), shade(), shade()]),
  ]);
  await open(page, `/compare/${id}`);
  await page.getByRole("button", { name: "More", exact: true }).first().click();
  await pick(page, "Archive");
  await expect(page).toHaveURL(/\/images$/);
  await expect
    .poll(async () => (await read(request, id)) as { archivedAt?: number })
    .toHaveProperty("archivedAt");
  await listComparisons(page, title);
  await filter(page, "Archived");
  // The search is debounced; until it applies the list holds every archived comparison.
  await expect(card(page, title)).toBeVisible();
  // An archived comparison's one action is its own button.
  await expect(page.getByRole("button", { name: "More", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Restore", exact: true }).click();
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
  await expect(page).not.toHaveURL(new RegExp(`/compare/${id}(?:\\?|$)`));
});

test("Show in Gallery lists a comparison's results @shared", async ({ page, request }) => {
  const response = await request.post("/api/plugins/compare/comparisons", {
    data: {
      prompt: unique("A glass lantern"),
      vary: { axis: "seed", base: { kind: "image", model: "fixture-image" }, values: [3, 4] },
    },
  });
  const { id } = (await response.json()) as { id: number };
  await open(page, `/compare/${id}`);
  await page.getByRole("button", { name: "More", exact: true }).first().click();
  await pick(page, "Show in Gallery");
  await expect(page).toHaveURL(/\/images$/);
});

test("A compared result's Details open its comparison", async ({ page, request }) => {
  const title = unique("Kite Pair");
  const [first] = (await generate(request, { prompt: unique("A teal kite"), seed: 9 })).results;
  const [second] = (await generate(request, { prompt: unique("A red kite"), seed: 9 })).results;
  const id = await compare(request, title, [first!, second!]);
  await open(page, `/images/${first}`);
  await viewerReady(page);
  const openComparison = page.getByRole("link", { name: "Open Comparison", exact: true });
  // Desktop keeps the Details panel open between viewers, so Details may close it.
  await expect(async () => {
    if (!(await openComparison.isVisible())) await action(page, "Details").click();
    await expect(openComparison).toBeVisible({ timeout: 1_500 });
  }).toPass();
  // A phone's sheet slides up, so an early tap can miss.
  await expect(async () => {
    await openComparison.click({ timeout: 2_000 });
    await expect(page).toHaveURL(new RegExp(`/compare/${id}$`), { timeout: 1_500 });
  }).toPass();
  await expect(page.getByText(/ 2 Variants · /)).toBeVisible();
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
    await expect(page.getByText(/^Not enough memory right now/)).toBeVisible();
    await expect(page.getByText("The model ran out of memory.")).toHaveCount(0);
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
  const cards = page.getByRole("link", { name: new RegExp(`^${word} `) });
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
