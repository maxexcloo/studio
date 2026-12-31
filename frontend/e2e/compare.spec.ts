import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, open, test, unique, upload } from "./fixtures";
import {
  action,
  chooseView,
  closeOver,
  closeViewer,
  pick,
  tile,
  turnTo,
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

/** Lists the account's comparisons, a tile each. */
async function listComparisons(page: Page) {
  await open(page, "/images");
  await chooseView(page, "Comparisons");
}

/** The comparison's own More; a page-wide lookup can find a tile's on the gallery beneath. */
const more = (page: Page) =>
  page
    .getByRole("dialog", { name: "Comparison", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .first();
/** A random channel: the same images make the same comparison, which a retry would find under the last title. */
const shade = () => Math.floor(Math.random() * 256);
const heading = (page: Page, title: string) => page.getByRole("heading", { name: title, level: 1 });

test("A comparison's tile deals out its items and offers Open Comparison, and closing that returns to the list @shared", async ({
  page,
  request,
}) => {
  const title = unique("Garden Study");
  const first = await upload(request, "Backlit.png", [shade(), shade(), shade()]),
    second = await upload(request, "Overcast.png", [shade(), shade(), shade()]);
  const id = await compare(request, title, [first, second]);
  await listComparisons(page);
  // The newest side's tile stands for both.
  const pile = tile(page, second);
  await expect(pile.getByLabel("2 Items")).toBeVisible();
  await expect(tile(page, first)).toHaveCount(0);
  await pile.click();
  await expect(tile(page, first)).toBeVisible();
  await tile(page, first).click();
  await expect(page).toHaveURL(new RegExp(`/images/${first}$`));
  await closeViewer(page);
  await expect(pile).toHaveAttribute("aria-expanded", "true");
  await pile.getByRole("button", { name: "Open Comparison", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/compare/${id}(?:\\?|$)`));
  await expect(heading(page, title)).toBeVisible();
  // Uploads have no model to run again.
  await more(page).click();
  await expect(page.getByRole("menuitem", { name: /^Recreate in Composer/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^(Add Variant|Compare Again)/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  // The unfolded pile beneath has a Close of its own.
  await page
    .getByRole("dialog", { name: "Comparison", exact: true })
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await expect(page).toHaveURL(/\/images$/);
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
  await expect(page).toHaveURL(/\/iterate\/[\da-f-]{36}:\d+$/);
});

test("A comparison's sides swipe one to the next in the viewer, and closing selects the last one seen", async ({
  page,
  request,
}) => {
  const ids = [
    await upload(request, "Swell A.png", [shade(), shade(), shade()]),
    await upload(request, "Swell B.png", [shade(), shade(), shade()]),
  ];
  const id = await compare(request, unique("Swell Pair"), ids);
  await open(page, `/compare/${id}`);
  const comparison = page.getByRole("dialog", { name: "Comparison", exact: true });
  const other = comparison.getByRole("button", { name: /^Select / });
  const second = (await other.getAttribute("aria-label"))!.replace("Select ", "");
  await comparison.getByRole("button", { name: /^Open / }).click();
  await expect(page).toHaveURL(new RegExp(`/images/${ids[0]}\\?`));
  await turnTo(page, true, ids[1]!);
  await expect(
    page
      .locator("[data-viewer]")
      .getByText(second, { exact: true })
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  await closeOver(page, /^\/compare\/\d+$/);
  await expect(
    comparison.getByRole("button", { name: `Open ${second}`, exact: true }),
  ).toBeVisible();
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

test("A comparison opened by its link keeps its keys once the gallery beneath loads @shared", async ({
  page,
  request,
}) => {
  const id = await compare(request, unique("Reef Pair"), [
    await upload(request, "Reef A.png", [shade(), shade(), shade()]),
    await upload(request, "Reef B.png", [shade(), shade(), shade()]),
  ]);
  // The gallery's code arrives after the comparison shows, as it may on any slow connection.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/assets\/gallery-[^/]*\.js/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/compare/${id}`);
  const comparison = page.getByRole("dialog", { name: "Comparison", exact: true });
  await expect(comparison.getByRole("button", { name: "Pick Winner", exact: true })).toBeVisible();
  release();
  await expect(page.locator(".page-view a[data-id]").first()).toBeAttached();
  await page.keyboard.press("2");
  await expect(comparison.getByText("Winner", { exact: true })).toBeVisible();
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

test("Archive takes a comparison off the list, and Restore brings it back @shared", async ({
  page,
  request,
}) => {
  const title = unique("Spare Pair");
  const spare = [
    await upload(request, "Spare A.png", [shade(), shade(), shade()]),
    await upload(request, "Spare B.png", [shade(), shade(), shade()]),
  ];
  const id = await compare(request, title, spare);
  await open(page, `/compare/${id}`);
  await more(page).click();
  await pick(page, "Archive");
  await expect(page).toHaveURL(/\/images$/);
  await expect
    .poll(async () => (await read(request, id)) as { archivedAt?: number })
    .toHaveProperty("archivedAt");
  // Another comparison's tile says the list has loaded.
  const kept = [
    await upload(request, "Kept A.png", [shade(), shade(), shade()]),
    await upload(request, "Kept B.png", [shade(), shade(), shade()]),
  ];
  await compare(request, unique("Kept Pair"), kept);
  await listComparisons(page);
  await expect(tile(page, kept[1]!)).toHaveCount(1);
  await expect(tile(page, spare[1]!)).toHaveCount(0);
  // An archived comparison still opens, and its one action is its own button.
  await open(page, `/compare/${id}`);
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect
    .poll(async () => (await read(request, id)) as { archivedAt?: number })
    .not.toHaveProperty("archivedAt");
  await listComparisons(page);
  await expect(tile(page, spare[1]!)).toHaveCount(1);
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
  await more(page).click();
  await pick(page, "Compare in Composer");
  // The composer opens over the comparison, and closing it leaves that as it was.
  const composer = page.getByRole("dialog", { name: "Composer", exact: true });
  await expect(composer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
  await expect(page).toHaveURL(new RegExp(`/compare/${id}$`));
  await page.keyboard.press("Escape");
  await expect(composer).toBeHidden();
  await expect(more(page)).toBeVisible();
});

test("Compare in Composer brings an edit's own picture, and Undo the draft it replaced @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A copper fox at night"),
    typed = unique("A typed harbour");
  const edited = await upload(request, "Fox.png", [180, 120, 60]),
    own = await upload(request, "Harbour.png", [60, 110, 160]);
  const response = await request.post("/api/plugins/compare/comparisons", {
    data: {
      prompt,
      vary: {
        axis: "seed",
        base: {
          kind: "image",
          model: "fixture-image",
          settings: { references: [{ id: edited, role: "reference" }] },
        },
        values: [1, 2],
      },
    },
  });
  expect(response.ok()).toBe(true);
  const { id } = (await response.json()) as { id: number };
  await open(page, `/images/${own}`);
  await viewerReady(page);
  await action(page, "Edit").click();
  await pick(page, "Reference in Composer");
  const field = page.getByRole("textbox", { name: "Prompt", exact: true });
  await field.fill(typed);
  const pictures = page
    .getByRole("group", { name: "Chosen References", exact: true })
    .locator("img");
  await expect(pictures).toHaveCount(1);
  await expect(pictures).toHaveAttribute("src", new RegExp(`/${own}/`));
  await open(page, `/compare/${id}`);
  await more(page).click();
  await pick(page, "Compare in Composer");
  await expect(field).toHaveValue(prompt);
  await expect(pictures).toHaveCount(1);
  await expect(pictures).toHaveAttribute("src", new RegExp(`/${edited}/`));
  await page
    .getByRole("status")
    .filter({ hasText: "Draft replaced" })
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await expect(field).toHaveValue(typed);
  await expect(pictures).toHaveAttribute("src", new RegExp(`/${own}/`));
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
  await more(page).click();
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
  await more(page).click();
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
        error: "Not enough memory right now",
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
    await expect(page.getByText("Not enough memory right now")).toBeVisible();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await retried;
  });
});

test("A scouted matrix waits for the models to keep, then runs the rest of those alone @shared", async ({
  page,
  request,
}) => {
  const title = unique("Shoot-Out");
  const response = await request.post("/api/plugins/compare/comparisons", {
    data: {
      title,
      prompt: "",
      matrix: {
        base: { kind: "image", model: "" },
        prompts: ["a gum tree", "a wattle", "a banksia"],
        models: ["fixture-image", "fixture-cold"],
        scout: true,
      },
    },
  });
  expect(response.ok()).toBe(true);
  const { id } = (await response.json()) as Comparison;
  await open(page, `/compare/${id}`);
  await expect(heading(page, title)).toBeVisible();
  const keep = page.getByRole("switch", { name: /^Keep / });
  await expect(keep).toHaveCount(2);
  await expect(page.getByText("Waits for Your Pick")).toHaveCount(2);
  await keep.first().press("Space");
  await page.getByRole("button", { name: "Run Remaining · 1 Image", exact: true }).click();
  await expect(keep).toHaveCount(0);
  const variants = (await read(request, id)) as Comparison & { variants: { model: string }[] };
  expect(variants.variants.map((v) => v.model).filter((m) => m === "fixture-cold")).toHaveLength(3);
  expect(variants.variants).toHaveLength(5);
});
