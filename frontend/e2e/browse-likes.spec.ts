import type { Page } from "@playwright/test";

import { expect, isPhone, open, test, unique } from "./fixtures";
import {
  browser,
  civitaiPictures,
  modelDetails,
  openSource,
  pickFromMark,
  searchBox,
  selectionBar,
  showPlace,
  showTab,
} from "./helpers-browse";

const tile = (page: Page, id: string) => browser(page).locator(`[data-post=${id}]`);
const viewerBar = (page: Page) => page.locator("[data-chrome]").getByRole("toolbar");
const names = async (bar: ReturnType<typeof viewerBar>) =>
  bar
    .getByRole("button")
    .evaluateAll((all) => all.map((b) => b.getAttribute("aria-label") || b.textContent?.trim()));

/** Opens a subreddit whose posts are this run's alone. */
async function openOwn(page: Page) {
  const own = unique("").trim();
  await openSource(page, "Reddit");
  const search = await searchBox(page, "Search Reddit or Paste a Link");
  await search.fill(`r/own_${own}`);
  await search.press("Enter");
  await expect(tile(page, `slow4${own}`)).toBeVisible();
  return own;
}

test("A post of several keeps Import's icon while its choices are open", async ({ page }) => {
  const own = await openOwn(page);
  await tile(page, `flock2${own}`)
    .getByRole("link", { name: /^A flock over the bay/ })
    .click();
  await viewerBar(page).getByRole("button", { name: "Import", exact: true }).click();
  const rows = page.getByRole("menu").getByRole("menuitem");
  await expect(rows).toHaveText(["Import", "Import All"]);
  await expect(page.locator("[data-chrome] [aria-expanded=true] svg path").first()).toBeAttached();
  await expect(rows.first().locator("svg path").first()).toBeAttached();
});

test("A post's menu lists Open on Reddit last, with where it leads @shared", async ({ page }) => {
  const own = await openOwn(page);
  await tile(page, `slow4${own}`)
    .getByRole("link", { name: /^A slow egret/ })
    .click({ button: "right" });
  const rows = (await page.getByRole("menu").getByRole("menuitem").allTextContents())
    .map((n) => n.trim())
    .filter(Boolean);
  expect(rows).toContain("Recreate");
  expect(rows.indexOf("Open on Reddit")).toBe(rows.length - 1);
});

for (const source of ["Civitai", "Reddit"] as const)
  test(`${source}'s selection likes and hides as the gallery's does`, async ({ page }) => {
    let chosen;
    if (source === "Civitai") {
      await civitaiPictures(page);
      // An id of its own, as other specs read the image hidden here.
      const id = Date.now();
      await page.route("**/api/plugins/civitai/media?**", async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        for (const m of json.items ?? []) if (m.id === 11) m.id = id;
        await route.fulfill({ response, json });
      });
      await openSource(page, "Civitai");
      await showTab(page, "Images");
      chosen = browser(page).locator(`[data-tile='media:${id}']`);
    } else {
      chosen = tile(page, `slow4${await openOwn(page)}`);
    }
    await browser(page).getByRole("button", { name: "Select", exact: true }).click();
    const bar = selectionBar(page);
    const height = (await bar.boundingBox())!.height;
    const choose = () =>
      chosen
        .getByRole("button", { name: /Image by painter|A slow egret/ })
        .first()
        .click();
    const again = async () => {
      await expect(bar).toHaveCount(0);
      await browser(page).getByRole("button", { name: "Select", exact: true }).click();
      await choose();
    };
    await choose();
    expect((await bar.boundingBox())!.height).toBe(height);
    expect(await names(bar)).toEqual([
      "Exit Selection",
      "All",
      ...(isPhone(page) ? [] : ["Import"]),
      "Like",
      "Dislike",
      "More",
    ]);
    // Everything in one row inside the screen.
    const box = (await bar.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    // One press likes and finishes the selection; the next takes the like back.
    await bar.getByRole("button", { name: "Like", exact: true }).click();
    await again();
    await bar.getByRole("button", { name: "Undo Like", exact: true }).click();
    await expect(page.getByText("Removed from Liked")).toBeVisible();
    await again();
    await bar.getByRole("button", { name: "Dislike", exact: true }).click();
    await expect(chosen).toHaveCount(0);
    await expect(bar).toHaveCount(0);
    await expect(page.getByText(/^Hid /)).toBeVisible();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(chosen).toBeVisible();
  });

test("A post without pictures has the same bar in its sheet, and Like keeps it in Liked", async ({
  page,
}) => {
  await page.route("**/api/plugins/reddit/listing?*", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    for (const p of json.items ?? []) if (p.id.startsWith("gone3")) p.media = null;
    await route.fulfill({ response, json });
  });
  const own = await openOwn(page);
  await showTab(page, "Posts");
  await tile(page, `gone3${own}`)
    .getByRole("link", { name: /^A heron long gone/ })
    .click();
  const bar = page.getByRole("dialog", { name: "Post", exact: true }).getByRole("toolbar");
  expect(await names(bar)).toEqual(["Open on Reddit", "Like", "Dislike", "More"]);
  await bar.getByRole("button", { name: "Like", exact: true }).click();
  await expect(bar.getByRole("button", { name: "Undo Like", exact: true })).toBeVisible();
  // Following it, hiding it and more from it sit together in ⋯.
  await bar.getByRole("button", { name: "More", exact: true }).click();
  const rows = await page.getByRole("menu").getByRole("menuitem").allTextContents();
  const at = rows.findIndex((r) => r.trim() === `Hide r/own_${own}`);
  expect(rows.slice(at, at + 3).map((r) => r.trim())).toEqual([
    `Hide r/own_${own}`,
    `Follow r/own_${own}`,
    `More from r/own_${own}`,
  ]);
  await page.keyboard.press("Escape");
  await expect(bar.getByRole("button", { name: "Open on Reddit", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  await showPlace(page, "Liked");
  await expect(tile(page, `gone3${own}`)).toBeVisible();
});

test("A Reddit picture's LoRA says what the Library knows of it @shared", async ({
  page,
  request,
}) => {
  const id = `wash-${Date.now()}`;
  await request.put(`/api/library/items/loras/${id}`, {
    data: {
      name: "Harbour Wash",
      description: "Soft harbour light.",
      data: { triggers: ["harbourwash"] },
    },
  });
  await page.route("**/api/plugins/reddit/metadata?*", (route) =>
    route.fulfill({
      json: {
        metadata: {
          tool: "Automatic1111",
          prompt: "a heron",
          resources: [{ name: id, type: "lora", weight: 0.7 }],
        },
      },
    }),
  );
  const own = await openOwn(page);
  await tile(page, `heron1${own}`)
    .getByRole("link", { name: /^A heron at dawn/ })
    .click();
  const lora = (await modelDetails(page)).getByRole("listitem").filter({ hasText: "Harbour Wash" });
  await expect(lora).toContainText(/0\.7.*Soft harbour light\..*harbourwash/);

  // Its record opens over Administration's LoRAs too, where Browse was opened from them.
  await open(page, "/administration/loras");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Browse Civitai", exact: true }).click();
  await pickFromMark(page, "Reddit");
  await tile(page, "heron1")
    .getByRole("link", { name: /^A heron at dawn/ })
    .click();
  await (await modelDetails(page)).getByRole("link", { name: "Library Record" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Edit LoRA", exact: true })
      .getByRole("textbox", { name: "Name", exact: true }),
  ).toHaveValue("Harbour Wash");
});
