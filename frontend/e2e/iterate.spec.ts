import type { Locator } from "@playwright/test";

import { chatRuns, expect, isPhone, open, test, unique } from "./fixtures";
import { pick } from "./helpers";
import { log, openChat, withActions } from "./helpers-chat";
import {
  animate,
  backToTrails,
  freshTrail,
  newTrail,
  pictures,
  prompt,
  row,
  send,
  TRAIL_STEP,
  trailList,
} from "./helpers-iterate";

// Iterate opens on the account's latest trail, which every spec here moves, so they run one at a time.
test.describe.configure({ mode: "serial" });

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
  // The trail reads down to its newest step.
  const regions = page.getByRole("region", { name: "Iterate", exact: true }).getByRole("region");
  await expect(regions.nth(0)).toHaveAccessibleName(first);
  await expect(regions.nth(1)).toHaveAccessibleName(rewritten);
});

test("An edited prompt runs as written as the newest step", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A blue apple");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await expect(step.locator("[data-id]:not([inert] *)").first()).toBeVisible();
  let rewrites = 0;
  await page.route(/\/api\/plugins\/chat\/assist/, (route) => {
    rewrites++;
    return route.continue();
  });
  const openStepAction = async (name: string) => {
    await step.getByRole("button", { name: "Step Actions", exact: true }).click();
    await pick(page, name);
  };
  const field = page.getByRole("textbox", { name: "Prompt", exact: true }).last();
  // Cancel goes back to typing a change.
  await openStepAction("Edit Prompt");
  await expect(field).toHaveValue(first);
  await page.getByRole("button", { name: "Cancel", exact: true }).last().click();
  await expect(page.getByText("Editing prompt", { exact: true })).toHaveCount(0);
  await expect(field).toHaveValue("");
  if (isPhone(page)) {
    await page.goBack();
    await expect(page.getByRole("dialog", { name: "Composer" })).toBeHidden();
  }
  await openStepAction("Edit Prompt");
  await expect(field).toHaveValue(first);
  const edited = `${first} on a plate`;
  await field.fill(edited);
  if (isPhone(page)) await page.getByRole("button", { name: "Done", exact: true }).click();
  await page
    .getByRole("button", { name: /^Generate/ })
    .last()
    .click();
  const second = page.getByRole("region", { name: edited, exact: true });
  await expect(second.locator("[data-id]:not([inert] *)").first()).toBeVisible();
  await expect(page.getByText("Editing prompt", { exact: true })).toHaveCount(0);
  const regions = page.getByRole("region", { name: "Iterate", exact: true }).getByRole("region");
  await expect(regions).toHaveCount(2);
  await expect(regions.last()).toHaveAccessibleName(edited);
  expect(rewrites).toBe(0);
});

test("A change that asks to vary makes one step of pictures with their own prompts", async ({
  page,
  request,
}) => {
  await freshTrail(page);
  const first = unique("A wooden chair");
  await send(page, first);
  await expect(pictures(page, first)).toHaveCount(1);
  // The second is slow, so the step can be seen half made.
  const variations = [`${first} in red`, `fixture:slow ${first} in blue`];
  const change = `fixture:reply ${JSON.stringify({ variations })}`;
  await send(page, change);
  const step = page.getByRole("region", { name: change, exact: true });
  await expect(pictures(page, change)).toHaveCount(1, { timeout: 15_000 });
  await expect(step.getByLabel("Generating")).toHaveCount(1);
  await expect(step.getByText("1 of 2", { exact: true })).toBeVisible();
  await expect(pictures(page, change)).toHaveCount(2, { timeout: 15_000 });
  await expect(step.getByLabel("Generating")).toHaveCount(0);
  // It is one step on another visit too.
  await page.reload();
  if (isPhone(page)) await backToTrails(page);
  await row(page, first).getByRole("button").first().click();
  const regions = page.getByRole("region", { name: "Iterate", exact: true }).getByRole("region");
  await expect(pictures(page, change)).toHaveCount(2);
  await expect(regions).toHaveCount(2);
  // No one prompt is the step's, so each picture's menu edits its own.
  await step.getByRole("button", { name: "Step Actions", exact: true }).click();
  await expect(page.getByRole("menu").getByText("Edit Prompt", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  // The next change builds on the prompt that was varied, not on a variation.
  const asked = page.waitForRequest(TRAIL_STEP);
  await send(page, `fixture:reply {"prompt":"${first} in fog"}`);
  expect((await asked).postDataJSON().basePrompt).toBe(first);
  await expect(pictures(page, `${first} in fog`)).toHaveCount(1, { timeout: 15_000 });
  const varied = await pictures(page, change).evaluateAll((tiles) =>
    tiles.map((tile) => Number((tile as HTMLElement).dataset.id)),
  );
  const prompts = await Promise.all(
    varied.map(async (id) => (await (await request.get(`/api/media/${id}`)).json()).prompt),
  );
  expect(prompts.sort()).toEqual(variations.sort());
});

test("Vary makes variations of a step's prompt, or of one picture's", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A wool scarf");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await expect(pictures(page, first)).toHaveCount(1);
  const field = page.getByRole("textbox", { name: "Prompt", exact: true }).last();
  const varying = page.getByText("Varying prompt", { exact: true }).last();
  const run = async () => {
    const asked = page.waitForRequest(TRAIL_STEP);
    const generate = page.getByRole("button", { name: /^Generate/ });
    await generate.last().click();
    return (await asked).postDataJSON();
  };
  const closed = () => expect(page.getByRole("dialog", { name: "Composer" })).toBeHidden();
  // Cancel goes back to typing a change.
  const openVary = async () => {
    await step.getByRole("button", { name: "Step Actions", exact: true }).click();
    await pick(page, "Vary");
  };
  await openVary();
  await expect(varying).toBeVisible();
  await expect(field).toHaveAttribute("placeholder", "What to vary? (e.g. outfits, lighting)…");
  await page.getByRole("button", { name: "Cancel", exact: true }).last().click();
  await expect(page.getByText("Varying prompt", { exact: true })).toHaveCount(0);
  if (isPhone(page)) {
    await page.goBack();
    await closed();
  }
  // With nothing typed, the writer chooses what to vary.
  await openVary();
  await expect(varying).toBeVisible();
  expect(await run()).toMatchObject({ vary: true, basePrompt: first, variants: 4 });
  await expect(pictures(page, "Vary")).toHaveCount(4, { timeout: 15_000 });
  await expect(page.getByText("Varying prompt", { exact: true })).toHaveCount(0);
  await closed();
  // A picture's own prompt varies from its menu.
  await pictures(page, "Vary").first().dispatchEvent("contextmenu", { clientX: 60, clientY: 200 });
  await pick(page, "Vary");
  await expect(varying).toBeVisible();
  if (!isPhone(page)) await expect(field).toBeFocused();
  await field.fill("outfits");
  if (isPhone(page)) await page.getByRole("button", { name: "Done", exact: true }).click();
  const asked = await run();
  expect(asked).toMatchObject({ vary: true, change: "outfits" });
  expect(asked.basePrompt).toMatch(new RegExp(`^${first} in (red|blue|green|gold)$`));
  await expect(pictures(page, "Vary outfits")).toHaveCount(4, { timeout: 15_000 });
});

test("A trail's changes are written by the chat model picked in its composer", async ({ page }) => {
  // The fake Radiance serves one chat model, so a second is added here, and answers as that one.
  await page.route("**/api/plugins/chat/models", async (route) => {
    const models = await (await route.fetch()).json();
    const other = { id: "cloud-writer", name: "Cloud Writer", cloud: true, capabilities: {} };
    await route.fulfill({ json: { ...models, data: [...models.data, other] } });
  });
  const used: string[] = [];
  await page.route(TRAIL_STEP, (route) => {
    const body = route.request().postDataJSON() as { model: string };
    used.push(body.model);
    return route.continue({ postData: { ...body, model: "fixture-chat" } });
  });
  await freshTrail(page);
  const first = unique("A long name for a trail about a wooden boat");
  await send(page, first);
  const picture = (name: string) =>
    page.getByRole("region", { name, exact: true }).locator("[data-id]:not([inert] *)").first();
  await expect(picture(first)).toBeVisible();
  const chip = page.getByRole("button", { name: "Writing Model", exact: true });
  const picker = page.getByRole("dialog", { name: "Writing Model", exact: true });
  await chip.click();
  await picker.getByRole("button", { name: "Cloud Writer", exact: true }).click();
  await expect(picker).toBeHidden();
  if (isPhone(page)) {
    // The trail's name keeps some room, and nothing runs off the narrowest phone.
    await page.setViewportSize({ width: 320, height: 800 });
    const title = page.getByRole("heading", { name: first, exact: true }).first();
    expect((await title.boundingBox())!.width).toBeGreaterThan(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  }
  await send(page, `fixture:reply {"prompt":"${first} in fog"}`);
  await expect(picture(`${first} in fog`)).toBeVisible();
  // The pick lasts, until Use Default goes back to Studio's.
  await page.reload();
  await newTrail(page);
  const next = unique("A paper lantern");
  await send(page, next);
  await expect(picture(next)).toBeVisible();
  await chip.click();
  await expect(
    picker.getByRole("button", { name: "Cloud Writer", exact: true }).first(),
  ).toHaveAttribute("aria-pressed", "true");
  await picker.getByRole("button", { name: "Use Default", exact: true }).click();
  await expect(
    picker.getByRole("button", { name: "Fixture Chat", exact: true }).first(),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await send(page, `fixture:reply {"prompt":"${next} at noon"}`);
  await expect(picture(`${next} at noon`)).toBeVisible();
  expect(used).toEqual(["cloud-writer", "fixture-chat"]);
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
  await expect(trailList(page).getByText("No Matching Trails")).toBeVisible();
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
  // Taller than the screen whatever either holds; settle its resize before scrolling up.
  await page.addStyleTag({ content: ".page-stack { min-height: 3000px !important }" });
  const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  await frame();
  await frame();
  const scrollY = () => page.evaluate(() => window.scrollY);
  const down = async (to: number) => {
    await page.evaluate((y) => scrollTo(0, y), to);
    await expect.poll(scrollY).toBe(to);
    await frame();
  };
  const tab = page.getByRole("tab", { name: "Iterate", exact: true });
  await down(300);
  await backToTrails(page);
  await expect(trailList(page)).toBeVisible();
  await expect.poll(scrollY).toBe(0);
  await down(200);
  await page.evaluate(() => history.back());
  await expect(trailList(page)).toBeHidden();
  await expect.poll(scrollY).toBe(300);
  await tab.tap();
  await expect(trailList(page)).toBeVisible();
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

test("A picture's Animate menu says why Animate couldn't run @shared", async ({ page }) => {
  // The reply names a failure per item only when Radiance's writer fails, which the fake doesn't.
  // Both paths fail alike: Review Prompt, a shared preference other specs may change, picks one.
  await page.route(/\/api\/plugins\/chat\/animate(\/prompts)?$/, (route) =>
    route.fulfill({ json: { prompts: [{ id: 1, error: "The motion writer failed" }], jobs: [] } }),
  );
  await freshTrail(page);
  const first = unique("A paper boat");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await animate(page, step);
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

test("A clip animated from a step's Animate menu shows in that step", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A windmill");
  await send(page, first);
  const step = page.getByRole("region", { name: first, exact: true });
  await expect(step.getByRole("button", { name: "Image" })).toHaveCount(1);
  await animate(page, step);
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
  await withActions(page, "Generated 1 Image");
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

test("A long trail opens at its newest step clear of the composer, and loads older ones in place", async ({
  page,
}) => {
  test.slow();
  // Chat's own composer shares the dock's look; Iterate must make room for its own.
  await open(page, "/chat");
  await page.getByRole("tab", { name: "Iterate", exact: true }).click();
  await newTrail(page);
  const first = unique("A tin robot");
  const region = (name: string) => page.getByRole("region", { name, exact: true });
  const picture = (name: string) => region(name).locator("[data-id]:not([inert] *)").last();
  const composer = page.getByRole("form", { name: "Composer" });
  /** The step's last picture ends just above the composer, in view. */
  const atEnd = (name: string) =>
    expect(async () => {
      const tile = (await picture(name).boundingBox())!;
      const dock = (await composer.boundingBox())!;
      const gap = dock.y - tile.y - tile.height;
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThan(80);
    }).toPass();
  const scrollTo = (y: number) =>
    page.evaluate((top) => {
      const pane = document.querySelector(
        '.page-view[aria-label="Iterate"] .pane.flex-1:not(nav)',
      )!;
      const own = getComputedStyle(pane).overflowY === "auto";
      (own ? pane : document.scrollingElement!).scrollTo(0, top);
    }, y);
  // A page of two, so the first steps load only as the reader nears them.
  await page.route(/\/api\/media\?.*origin-ref=trail/, (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });
  await send(page, first);
  await expect(picture(first)).toBeVisible();
  await atEnd(first);
  const names = ["in snow", "at night", "under rain", "by a lake", "at dawn"].map(
    (change) => `${first} ${change}`,
  );
  for (const name of names) {
    // A step sent from further up comes into view.
    await scrollTo(0);
    await send(page, `fixture:reply {"prompt":"${name}"}`);
    await expect(picture(name)).toBeVisible();
    await atEnd(name);
  }
  await newTrail(page);
  if (isPhone(page)) await backToTrails(page);
  await row(page, first).getByRole("button").first().click();
  await atEnd(names.at(-1)!);
  // Scrolling up loads the rest above what is in view, and the first step is reached.
  await expect(async () => {
    await scrollTo(0);
    await expect(picture(first)).toBeInViewport({ timeout: 500 });
  }).toPass();
  const regions = page.getByRole("region", { name: "Iterate", exact: true }).getByRole("region");
  await expect(regions).toHaveCount(names.length + 1);
  await expect(regions.first()).toHaveAccessibleName(first);
  await expect(regions.last()).toHaveAccessibleName(names.at(-1)!);
});

test("Older steps load above without moving the step being read", async ({ page }) => {
  test.slow();
  await freshTrail(page);
  const first = unique("A clay whale");
  const region = (name: string) => page.getByRole("region", { name, exact: true });
  const names = [first, ...["one", "two", "three", "four"].map((n) => `${first} ${n}`)];
  for (const [i, name] of names.entries()) {
    await send(page, i ? `fixture:reply {"prompt":"${name}"}` : name);
    await expect(region(name).locator("[data-id]:not([inert] *)").first()).toBeVisible();
  }
  // The trail opens on its three newest steps, and the rest wait until let through.
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(/\/api\/media\?.*origin-ref=trail/, async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set("limit", "3");
    if (url.searchParams.has("cursor")) await held;
    await route.continue({ url: url.toString() });
  });
  await page.reload();
  if (isPhone(page)) await backToTrails(page);
  await row(page, first).getByRole("button").first().click();
  const read = region(names[2]!);
  await expect(read).toBeAttached();
  await expect(region(names[1]!)).toHaveCount(0);
  await expect(region(names[4]!)).toBeInViewport();
  await read.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(200);
  const before = (await read.boundingBox())!.y;
  release();
  await expect(region(first)).toBeAttached();
  await page.waitForTimeout(200);
  expect(Math.abs((await read.boundingBox())!.y - before)).toBeLessThan(2);
});

test("Trails sort by name and filter, and Use Default restores them @shared", async ({ page }) => {
  const tag = unique("Sorted").replace(/\W/g, "");
  for (const name of [`${tag} apple`, `${tag} banana`]) {
    await freshTrail(page);
    await send(page, name);
    await expect(pictures(page, name)).toHaveCount(1, { timeout: 15_000 });
  }
  if (isPhone(page)) await backToTrails(page);
  const list = trailList(page);
  await list.getByRole("textbox", { name: "Search Trails", exact: true }).fill(tag);
  const rows = list.locator("[data-trail]").filter({ hasText: tag });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(`${tag} banana`);
  await list.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Name A–Z");
  await expect(rows.first()).toContainText(`${tag} apple`);
  const filters = list.getByRole("button", { name: "Filters", exact: true });
  await filters.click();
  await pick(page, "Has Videos");
  await page.keyboard.press("Escape");
  await expect(list.getByText("No Matching Trails")).toBeVisible();
  await list.getByRole("button", { name: "Use Default", exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(`${tag} apple`);
  await list.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Use Default");
  await expect(rows.first()).toContainText(`${tag} banana`);
});
