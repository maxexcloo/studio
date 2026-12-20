import type { Locator, Page } from "@playwright/test";

import { chatRuns, expect, isPhone, open, test, unique } from "./fixtures";
import { pick } from "./helpers";
import { log, openChat, withActions } from "./helpers-chat";

// Iterate opens on the account's latest trail, which every spec here moves, so they run one at a time.
test.describe.configure({ mode: "serial" });

const prompt = (page: Page) => page.getByRole("textbox", { name: "Prompt", exact: true });

/** Opens Iterate on a trail of its own, so no other spec's steps show. */
async function freshTrail(page: Page) {
  await open(page, "/iterate");
  await newTrail(page);
}

/** The list of trails: a sidebar on desktop, opened from the trail's header on phones. */
const trailList = (page: Page) => page.getByRole("complementary", { name: "Trails", exact: true });
const row = (page: Page, name: string) =>
  trailList(page).locator("[data-trail]").filter({ hasText: name });
const backToTrails = (page: Page) =>
  page.getByRole("button", { name: "Trails", exact: true }).click();

/** Starts a new trail; on a phone New Trail shows once the open one has a step, so an empty one is already new. */
async function newTrail(page: Page) {
  const button = page.getByRole("button", { name: "New Trail", exact: true });
  const empty = page.getByText("Start a Trail");
  await expect(button.or(empty).first()).toBeVisible();
  if (await button.isVisible()) await button.click();
  await expect(empty).toBeVisible();
}

async function send(page: Page, text: string) {
  await prompt(page).fill(text);
  await page.getByRole("button", { name: /^Generate/ }).click();
}

test("A first step shows at once and fills in with its results", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A blue apple");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await expect(step).toBeVisible();
  // The field clears for the next step, as Chat's does.
  await expect(prompt(page)).toHaveValue("");
  // Another spec's slow job may hold the one image lane first.
  await expect(step.locator("[data-id]:not([inert] *)").first()).toBeVisible({ timeout: 15_000 });
  await expect(step.getByLabel("Generating")).toHaveCount(0);
});

test("New Trail starts an empty one @shared", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A green pear");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await expect(step).toBeVisible();
  await page.getByRole("button", { name: "New Trail", exact: true }).click();
  await expect(page.getByText("Start a Trail")).toBeVisible();
  await expect(page.getByRole("region", { name: first, exact: true })).toBeHidden();
});

test("A short change makes a second step headed by the rewritten prompt", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A blue apple");
  await send(page, first);
  await expect(
    page
      .getByRole("region", { name: first, exact: true })
      .locator("[data-id]:not([inert] *)")
      .first(),
  ).toBeVisible();
  // The fake writer replies with the prompt this change asks for.
  const rewritten = `${first} with wings`;
  const change = `fixture:reply {"prompt":"${rewritten}"}`;
  await send(page, change);
  const second = page.getByRole("region", { name: rewritten, exact: true });
  await expect(second).toBeVisible();
  await expect(second.getByText(change, { exact: true })).toBeVisible();
  await expect(second.locator("[data-id]:not([inert] *)").first()).toBeVisible();
  // The first step stays below the second.
  const regions = page.getByRole("region", { name: "Iterate", exact: true }).getByRole("region");
  await expect(regions.nth(0)).toHaveAccessibleName(rewritten);
  await expect(regions.nth(1)).toHaveAccessibleName(first);
});

test("A failed step says so in its heading @shared", async ({ page }) => {
  await freshTrail(page);
  const posted = page.waitForResponse(
    (r) => r.url().endsWith("/api/jobs") && r.request().method() === "POST",
  );
  await send(page, "fixture:fail");
  const { id } = (await (await posted).json()) as { id: number };
  await expect(
    page
      .getByRole("region", { name: "fixture:fail", exact: true })
      .getByText("Failed", { exact: true }),
  ).toBeVisible();
  // The queue's spec counts the seeded failure alone.
  await page.request.delete(`/api/jobs/${id}`);
});

test("An earlier trail opens again from the list, which a phone shows in the trail's place", async ({
  page,
}) => {
  await freshTrail(page);
  const first = unique("A copper bell");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await expect(step.locator("[data-id]:not([inert] *)").first()).toBeVisible();
  await newTrail(page);
  await expect(step).toBeHidden();
  const composer = page.getByRole("form", { name: "Composer" });
  if (isPhone(page)) {
    await expect(trailList(page)).toBeHidden();
    await backToTrails(page);
    await expect(composer).toBeHidden();
    // Back returns to the trail the list took the place of.
    await page.goBack();
    await expect(page.getByText("Start a Trail")).toBeVisible();
    await expect(composer).toBeVisible();
    await backToTrails(page);
  }
  const listed = row(page, first);
  await expect(listed).toContainText("1 Step");
  await expect(listed.locator("img")).toHaveCount(1);
  await listed.getByRole("button").first().click();
  await expect(step.locator("[data-id]:not([inert] *)").first()).toBeVisible();
  await expect(composer).toBeVisible();
  if (isPhone(page)) await expect(trailList(page)).toBeHidden();
  else await expect(listed).toHaveAttribute("aria-current", "page");
});

test("The list searches, renames and shows a trail in the gallery", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A glass heron");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await expect(step.locator("[data-id]:not([inert] *)").first()).toBeVisible();
  if (isPhone(page)) await backToTrails(page);
  const search = page.getByRole("textbox", { name: "Search Trails", exact: true });
  await search.fill("no such trail");
  await expect(trailList(page).getByText("No trails match.")).toBeVisible();
  await search.fill(first.toUpperCase());
  await expect(trailList(page).locator("[data-trail]")).toHaveCount(1);
  const menu = row(page, first).getByRole("button", { name: `More for ${first}`, exact: true });
  await menu.click();
  await pick(page, "Rename…");
  const name = unique("Heron Study");
  const dialog = page.getByRole("dialog", { name: "Rename Trail" });
  await dialog.getByRole("textbox", { name: "Title" }).fill(name);
  await dialog.getByRole("button", { name: "Rename", exact: true }).click();
  await search.fill(name);
  await expect(row(page, name)).toBeVisible();
  // A right-click, or a hold on a phone, opens the same menu.
  await row(page, name).dispatchEvent("contextmenu", { clientX: 60, clientY: 200 });
  await pick(page, "Show in Gallery");
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByText("From Trail", { exact: true })).toBeVisible();
  await expect(page.locator('[role="button"][data-id]:not([inert] *)')).toHaveCount(1);
});

test("On a phone the list and the open trail scroll with the window, each to its own place", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Pages scroll with the window on phones");
  await freshTrail(page);
  const first = unique("A long fence");
  await send(page, first);
  await expect(
    page
      .getByRole("region", { name: first, exact: true })
      .locator("[data-id]:not([inert] *)")
      .first(),
  ).toBeVisible();
  // Taller than the screen whatever either holds.
  await page.addStyleTag({ content: ".page-stack { min-height: 3000px !important }" });
  const scrollY = () => page.evaluate(() => window.scrollY);
  const down = async (to: number) => {
    await page.evaluate((y) => scrollTo(0, y), to);
    await expect.poll(scrollY).toBe(to);
    // Its place is kept as the scroll is heard.
    await page.evaluate(() => new Promise((frame) => requestAnimationFrame(frame)));
  };
  const tab = page.getByRole("tab", { name: "Iterate", exact: true });
  await down(300);
  // The trail's header stays in view beneath the top bar.
  await backToTrails(page);
  await expect(trailList(page)).toBeVisible();
  await expect.poll(scrollY).toBe(0);
  await down(200);
  await page.evaluate(() => history.back());
  await expect(trailList(page)).toBeHidden();
  await expect.poll(scrollY).toBe(300);
  await tab.tap();
  await expect.poll(scrollY).toBe(0);
  await backToTrails(page);
  await expect.poll(scrollY).toBe(200);
  await tab.tap();
  await expect.poll(scrollY).toBe(0);
  await down(200);
  // Another page and back keeps the list where it was.
  await page.getByRole("tab", { name: "Images", exact: true }).tap();
  await expect(page).toHaveURL(/\/images$/);
  await tab.tap();
  await expect(trailList(page)).toBeVisible();
  await expect.poll(scrollY).toBe(200);
  // The status-bar tap.
  await expect(page.locator("html")).toHaveAttribute("data-scroll", "page");
  await down(0);
});

test("A change the writer can't use stays in the field @shared", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A red kite");
  await send(page, first);
  await expect(
    page
      .getByRole("region", { name: first, exact: true })
      .locator("[data-id]:not([inert] *)")
      .first(),
  ).toBeVisible();
  // The fake writer's plain reply has no prompt in it.
  await send(page, "Add a long tail");
  await expect(page.getByText("The chat model returned an unusable reply")).toBeVisible();
  await expect(prompt(page)).toHaveValue("Add a long tail");
});

test("Another browser follows the trail a step was just added to @shared", async ({
  browser,
  page,
}) => {
  // Two browsers, and steps added again while specs alongside take the latest trail.
  test.slow();
  await freshTrail(page);
  const first = unique("A brass key");
  await send(page, first);
  await expect(
    page
      .getByRole("region", { name: first, exact: true })
      .locator("[data-id]:not([inert] *)")
      .first(),
  ).toBeVisible();
  const other = await browser.newContext({ baseURL: process.env.STUDIO_URL });
  const second = await other.newPage();
  await open(second, "/iterate");
  // It follows the account's latest trail, which a spec running alongside may take over; a step
  // added again makes this one the latest again.
  const follows = (text: string, shown: (step: Locator) => Locator) =>
    expect(async () => {
      await send(page, `fixture:reply {"prompt":"${text}"}`);
      await expect(
        shown(second.getByRole("region", { name: text, exact: true })).first(),
      ).toBeVisible({ timeout: 5_000 });
    }).toPass();
  await follows(`${first} on a chain`, (step) => step.locator("[data-id]:not([inert] *)"));
  // A step shows on the other page as soon as it's queued, with its tiles generating.
  await follows(`fixture:slow ${first} in the rain`, (step) => step.getByLabel("Generating"));
  await other.close();
});

test("A picture's play button says why Animate couldn't run @shared", async ({ page }) => {
  // The reply names a failure per item only when Radiance's writer fails, which the fake doesn't.
  // Both paths fail alike: Review Prompt, a shared preference other specs may change, picks one.
  await page.route(/\/api\/plugins\/chat\/animate(\/prompts)?$/, (route) =>
    route.fulfill({ json: { prompts: [{ id: 1, error: "The motion writer failed" }], jobs: [] } }),
  );
  await freshTrail(page);
  const first = unique("A paper boat");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await step.getByRole("button", { name: "Animate", exact: true }).first().click();
  await expect(page.getByText("The motion writer failed")).toBeVisible();
});

test("Iterate's composer makes pictures whatever another page made last", async ({ page }) => {
  await open(page, "/videos");
  await expect(prompt(page)).toHaveAttribute("placeholder", "Describe a video…");
  await page.getByRole("tab", { name: "Iterate", exact: true }).click();
  await expect(prompt(page)).toHaveAttribute("placeholder", "Describe an image…");
  await page.getByRole("tab", { name: "Videos", exact: true }).click();
  await expect(prompt(page)).toHaveAttribute("placeholder", "Describe a video…");
});

test("A clip animated from a step's picture shows in that step @shared", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A windmill");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await expect(step.getByRole("button", { name: "Image" })).toHaveCount(1);
  await step.getByRole("button", { name: "Animate", exact: true }).first().click();
  // Review Prompt, a shared preference, may hold the motion prompt for Run.
  const review = page.getByRole("dialog", { name: "Review Prompt" });
  const clip = step.getByRole("button", { name: "Video" });
  await expect(review.or(clip)).toBeVisible();
  if (await review.isVisible())
    await review.getByRole("button", { name: "Run", exact: true }).click();
  await expect(clip).toBeVisible();
  // It shows its length, as a gallery tile does.
  await expect(clip).toContainText(/^\d+:\d\d$/);
  // The clip doesn't start a step of its own under the motion prompt.
  await expect(
    page.getByRole("region", { name: "A deterministic Studio fixture reply." }),
  ).toHaveCount(0);
});

test("A Chat result continues in Iterate on a trail that builds on it", async ({
  page,
  request,
}) => {
  const title = unique("Kite Trail");
  const first = unique("A yellow kite");
  const id = await chatRuns(request, title, [first]);
  await openChat(page, { id, title });
  await withActions(page, "1 Image");
  await log(page)
    .getByRole("toolbar", { name: "Result Actions", exact: true })
    .getByRole("button", { name: "More Actions", exact: true })
    .click();
  await pick(page, "Continue in Iterate");
  await expect(page).toHaveURL(/\/iterate$/);
  const start = page.getByRole("region", { name: first, exact: true });
  await expect(start.locator("[data-id]:not([inert] *)")).toHaveCount(1);
  // The fake writer replies with the prompt this change asks for.
  const rewritten = `${first} with a long tail`;
  await send(page, `fixture:reply {"prompt":"${rewritten}"}`);
  await expect(page.getByRole("region", { name: rewritten, exact: true })).toBeVisible();
});

test("A long trail scrolls its oldest step clear of the composer, after Chat has shown", async ({
  page,
}) => {
  // Chat's own composer shares the dock's look; Iterate must make room for its own.
  await open(page, "/chat");
  await page.getByRole("tab", { name: "Iterate", exact: true }).click();
  await newTrail(page);
  const first = unique("A tin robot");
  await send(page, first);
  const oldest = page.getByRole("region", { name: first, exact: true });
  await expect(oldest.locator("[data-id]:not([inert] *)").first()).toBeVisible();
  for (const change of ["in snow", "at night", "under rain"]) {
    const text = `${first} ${change}`;
    await send(page, `fixture:reply {"prompt":"${text}"}`);
    await expect(
      page
        .getByRole("region", { name: text, exact: true })
        .locator("[data-id]:not([inert] *)")
        .first(),
    ).toBeVisible();
  }
  const composer = page.getByRole("form", { name: "Composer" });
  await expect(async () => {
    await page.evaluate(() => {
      document.scrollingElement!.scrollTo(0, 1e6);
      for (const pane of document.querySelectorAll(".pane")) pane.scrollTop = 1e6;
    });
    const tile = (await oldest.locator("[data-id]:not([inert] *)").last().boundingBox())!;
    const dock = (await composer.boundingBox())!;
    expect(tile.y + tile.height).toBeLessThanOrEqual(dock.y);
  }).toPass();
});
