import type { Locator, Page } from "@playwright/test";

import { chatRuns, expect, open, test, unique } from "./fixtures";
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

/** Starts a new trail; New Trail shows once a trail has a step, so an empty trail is already new. */
async function newTrail(page: Page) {
  const button = page.getByRole("button", { name: "New Trail", exact: true });
  const empty = page.getByText("Start a Trail");
  await expect(button.or(empty)).toBeVisible();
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

test("An earlier trail opens again from the trail picker @shared", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A copper bell");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await expect(step.locator("[data-id]:not([inert] *)").first()).toBeVisible();
  await newTrail(page);
  await page.getByRole("button", { name: "Trails", exact: true }).click();
  await pick(page, first);
  await expect(step.locator("[data-id]:not([inert] *)").first()).toBeVisible();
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
