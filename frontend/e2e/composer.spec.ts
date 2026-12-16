import type { Page } from "@playwright/test";

import { expect, isPhone, open, test, unique } from "./fixtures";
import { onePage } from "./helpers";

/** Opens the composer and returns its prompt: on phones the drawer's, which a lazy chunk delivers after the page loads. */
async function openComposer(page: Page) {
  await open(page, "/create");
  const sheet = page.getByRole("dialog", { name: "Composer", exact: true });
  if (isPhone(page)) await expect(sheet).toBeVisible();
  return (isPhone(page) ? sheet : page).getByRole("textbox", { name: "Prompt", exact: true });
}

test("Build adds phrases by label, applies a pack over their sections and removes one", async ({
  page,
}) => {
  const own = unique("a cat on a windowsill");
  await (await openComposer(page)).fill(own);
  await page.getByRole("button", { name: "Build", exact: true }).click();
  const build = page.getByRole("dialog", { name: "Build", exact: true });
  await build.getByRole("button", { name: "Golden Hour", exact: true }).click();
  await expect(build.getByRole("button", { name: "Remove low golden hour sun" })).toBeVisible();
  await build.getByRole("button", { name: "Film Noir", exact: true }).click();
  await build.getByRole("button", { name: "Remove low angle looking up", exact: true }).click();
  const prompt = build.getByRole("group", { name: "In the Prompt", exact: true });
  await expect(prompt).toContainText(own);
  for (const kept of [
    "in a narrow alley lit by neon signs",
    "cinematic film still",
    "chiaroscuro light from a single source",
  ])
    await expect(prompt.getByRole("button", { name: `Remove ${kept}` })).toBeVisible();
  await expect(prompt.getByRole("button", { name: "Remove low angle looking up" })).toBeHidden();
  await expect(prompt.getByRole("button", { name: "Remove low golden hour sun" })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(build).toBeHidden();
});

test("An @ mention lists saved people and inserts the name", async ({ page, request }) => {
  const name = unique("Sora").replace(/\W/g, "");
  await request.put(`/api/plugins/library/items/people/${name.toLowerCase()}`, {
    data: { name, description: "Silver hair", data: { referenceIds: [] } },
  });
  const prompt = await openComposer(page);
  await prompt.fill(`a portrait of @${name.slice(0, 4)}`);
  await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
  await expect(prompt).toHaveValue(`a portrait of @${name} `);
});

test("The reference picker numbers a pick @shared", async ({ page }) => {
  await open(page, "/create");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const pictures = page.getByRole("group", { name: "Pictures", exact: true });
  // Skip the Upload tile, whose hidden file input also has the button role.
  await pictures.locator("button[aria-pressed=false]").first().click();
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(1);
});

test("The reference picker opens over a gallery with more pages to load @shared", async ({
  page,
}) => {
  await onePage(page);
  await open(page, "/create");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const pictures = page.getByRole("group", { name: "Pictures", exact: true });
  await pictures.locator("button[aria-pressed=false]").first().click();
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(1);
  await expect(page.getByText("Couldn't load the composer.")).toBeHidden();
});

const jobPosts = (page: Page) => {
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/jobs") posts.push(r.url());
  });
  return posts;
};

test("Cmd or Ctrl+Enter in the prompt sends the draft @shared", async ({ page }) => {
  await open(page, "/create");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(unique("A lighthouse"));
  const sent = page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/jobs",
  );
  await page.keyboard.press("ControlOrMeta+Enter");
  await sent;
});

test("A double tap on the compact Send queues one job", async ({ page }) => {
  const posts = jobPosts(page);
  await (await openComposer(page)).fill(unique("A red kite"));
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/images$/);
  const answered = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/jobs",
  );
  await page.getByRole("button", { name: "Generate", exact: true }).dblclick();
  await answered;
  expect(posts).toHaveLength(1);
});

test("Generate waits for a reference upload to finish @shared", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/reference-assets/upload", async (route) => {
    await held;
    await route.continue();
  });
  await open(page, "/create");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(unique("A paper boat"));
  await page.getByRole("button", { name: "References", exact: true }).click();
  await page.locator("input[type=file]").setInputFiles({
    name: "dot.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  const generate = page
    .getByRole("group", { name: "Generation Actions" })
    .getByRole("button", { name: /^(Generate|Edit)/ });
  await expect(generate).toHaveAttribute("aria-disabled", "true");
  release();
  await expect(generate).not.toHaveAttribute("aria-disabled", "true");
});

test("A press outside the composer collapses it without opening the tile beneath @shared", async ({
  page,
}) => {
  await open(page, "/images");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).click();
  await expect(page).toHaveURL(/\/create/);
  await page.locator('[role="button"][data-id]').first().click();
  await expect(page).toHaveURL(/\/images$/);
});

test("Clicking the prompt after Collapse opens the composer again @shared", async ({ page }) => {
  await openComposer(page);
  await page.getByRole("button", { name: "Collapse", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).click();
  await expect(page).toHaveURL(/\/create/);
});

test("Generate is in view when the composer opens", async ({ page }) => {
  await openComposer(page);
  await expect(
    page
      .getByRole("group", { name: "Generation Actions" })
      .getByRole("button", { name: /^(Generate|Edit)/ }),
  ).toBeInViewport({ ratio: 1 });
});

test("The model picker picks the first match with Enter @shared", async ({ page }) => {
  await openComposer(page);
  await page
    .getByRole("button", { name: /Fixture Image/ })
    .first()
    .click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill("Fixture Image");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
});
