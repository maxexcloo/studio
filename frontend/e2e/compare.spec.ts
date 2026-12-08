import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, isPhone, openDetails, test, tile, unique, upload } from "./fixtures";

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
    page.getByRole("radio", { name: isPhone(page) ? "Scroll" : "Side by Side", exact: true }),
  ).toBeChecked();
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await page.keyboard.press("2");
  const clear = page.getByRole("button", { name: "Clear Winner Fixture Image B", exact: true });
  await expect(clear).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await read(request, id)).winnerId).toBe(second);
  // Picking a winner likes it.
  await expect
    .poll(async () => (await (await request.get(`/api/media/${second}`)).json()).verdict)
    .toBe("like");
  await expect(page.getByText("2 Variants · Winner Picked")).toBeVisible();
  await page.keyboard.press("2");
  await expect(
    page.getByRole("button", { name: "Pick Fixture Image B as Winner", exact: true }),
  ).toBeVisible();
  await expect.poll(async () => (await read(request, id)).winnerId).toBeUndefined();
});

test("A comparison's winner is a liked variant the list can filter by @shared", async ({
  page,
  request,
}) => {
  const title = unique("Orchard Pair");
  const first = await upload(request, "Windfall.png", [200, 90, 60]);
  const second = await upload(request, "Blossom.png", [230, 180, 200]);
  const id = await compare(request, title, [first, second]);
  const card = page.getByRole("button", { name: `Open Comparison: ${title}`, exact: true });
  const list = (verdict: string) =>
    `/images/comparisons?q=${encodeURIComponent(title)}&verdict=${verdict}`;
  await page.goto(list("like"));
  await expect(page.getByText("No matches.")).toBeVisible();
  const picked = await request.put(`/api/plugins/compare/comparisons/${id}/winner`, {
    data: { mediaId: first },
  });
  expect(picked.ok()).toBe(true);
  await page.goto(list("like"));
  await expect(card).toBeVisible();
  await page.goto(list("dislike"));
  await expect(page.getByText("No matches.")).toBeVisible();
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
  await page.getByRole("button", { name: "Compare Again", exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp(`/compare/${id}$`));
  await expect(page.getByRole("link", { name: "Source Comparison", exact: true })).toBeVisible();
  // The new run's media arrives as its jobs finish, without reloading.
  await expect(page.getByRole("button", { name: "Like Seed 7", exact: true })).toBeVisible();
});

test("A compared result's Details open its comparison, whose Back returns to the result", async ({
  page,
  request,
}) => {
  const title = unique("Kite Pair");
  const prompt = unique("A teal kite");
  const [first] = (await generate(request, { prompt, seed: 9 })).results;
  const [second] = (await generate(request, { prompt: unique("A red kite"), seed: 9 })).results;
  const id = await compare(request, title, [first!, second!]);
  await page.goto(`/images/${first}`);
  const details = await openDetails(page, prompt);
  await details.getByRole("link", { name: "Open Comparison", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/compare/${id}$`));
  await expect(page.getByText("2 Variants · Seed 9", { exact: true })).toBeVisible();
  if (!isPhone(page)) {
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Shortcuts" })).toContainText("Pick a Winner");
    await page.keyboard.press("?");
  }
  await page.getByRole("link", { name: "Back to Result", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/images/${first}$`));
});

test("Show in Gallery shows the results a comparison made @shared", async ({ page, request }) => {
  const prompt = unique("A glass lantern");
  const response = await request.post("/api/plugins/compare/comparisons", {
    data: {
      prompt,
      vary: { axis: "seed", base: { kind: "image", model: "fixture-image" }, values: [3, 4] },
    },
  });
  const { id } = (await response.json()) as { id: number };
  await page.goto(`/compare/${id}`);
  await expect(page.getByRole("button", { name: "Like Seed 4", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Show in Gallery", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(tile(page, prompt)).toHaveCount(2);
});

test.describe(() => {
  // Once Studio's service worker takes the page, WebKit sends its requests past `page.route`.
  test.use({ serviceWorkers: "block" });

  // A real failure would join the shared account's failed queue, which other specs count.
  test("Retry runs a failed variant again in its place @shared", async ({ page, request }) => {
    const title = unique("Lamp Pair");
    const id = await compare(request, title, [
      await upload(request, "Lamp A.png", [200, 160, 40]),
      await upload(request, "Lamp B.png", [40, 60, 200]),
    ]);
    const path = `/api/plugins/compare/comparisons/${id}`;
    await page.route(`**${path}`, async (route) => {
      const comparison = await (await route.fetch()).json();
      comparison.variants[1] = {
        ...comparison.variants[1],
        error: "The model ran out of memory.",
        mediaIds: [],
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
    await page.goto(`/compare/${id}`);
    await expect(page.getByText("The model ran out of memory.")).toBeVisible();
    await page.getByRole("button", { name: /^Retry / }).click();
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
  await page.goto(`/images/comparisons?q=${encodeURIComponent(label)}`);
  const cards = page.getByRole("button", { name: /^Open Comparison: / });
  await expect(cards).toHaveCount(1);
  await expect(cards).toHaveAccessibleName(`Open Comparison: ${word} Small`);
  await page.goto(`/images/comparisons?q=${encodeURIComponent(word)}`);
  await page.getByRole("button", { name: "Sort Comparisons", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Most Variants", exact: true }).click();
  await expect(cards.first()).toHaveAccessibleName(`Open Comparison: ${word} Large`);
  await page.getByRole("button", { name: "Sort Comparisons", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Fewest Variants", exact: true }).click();
  await expect(cards.first()).toHaveAccessibleName(`Open Comparison: ${word} Small`);
  // The choice is remembered for the account; put it back for the other specs.
  await page.getByRole("button", { name: "Sort Comparisons", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Newest First", exact: true }).click();
});
