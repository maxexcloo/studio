import { expect, generate, holdFirst, open, test, unique } from "./fixtures";
import { pick, viewerAction, viewerReady } from "./helpers";

test("A clip's Animate is Extend, and its Edit changes it on a video model that takes a clip @shared", async ({
  page,
  request,
}) => {
  const [clip] = (
    await generate(request, { prompt: unique("A creek in spring") }, "done", {
      kind: "video",
      model: "fixture-video",
    })
  ).results;
  await open(page, `/videos/${clip}`);
  await viewerReady(page);
  await expect(page.locator('[data-menu="animate"]')).toHaveAccessibleName("Extend");
  await viewerAction(page, "Extend");
  await pick(page, "Custom…");
  const motion = page.getByRole("dialog", { name: "Custom Motion" });
  await expect(motion.getByRole("button", { name: "Extend", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  // Check Prompt is on by default, so the change waits for Run.
  await page.route("**/api/assistant", (route) =>
    route.fulfill({ json: { patch: { prompt: "A creek in snow" } } }),
  );
  await viewerAction(page, "Edit");
  await expect(page.getByRole("menuitem", { name: "Back & Forth", exact: true })).toBeVisible();
  await pick(page, "Custom…");
  const change = page.getByRole("dialog", { name: "Custom Change" });
  await change.getByRole("textbox", { name: "Change" }).fill("make it snow");
  await change.getByRole("button", { name: "Edit", exact: true }).click();
  const sent = page.waitForRequest((r) => r.url().endsWith("/api/jobs") && r.method() === "POST");
  await page
    .getByRole("dialog", { name: "Check Prompt" })
    .getByRole("button", { name: "Run", exact: true })
    .click();
  expect((await sent).postDataJSON()).toMatchObject({
    kind: "video",
    model: "fixture-video-frames",
    action: "edit",
    request: { prompt: "A creek in snow", references: [{ id: clip, role: "video" }] },
  });
});

test("Check Prompt can be cancelled while its prompt is written, and the next shows only its own @shared", async ({
  page,
  request,
}) => {
  const [id] = (await generate(request, { prompt: unique("A kite at rest") })).results;
  await open(page, `/images/${id}`);
  await viewerReady(page);
  const review = page.getByRole("dialog", { name: "Check Prompt", exact: true });
  const start = async (motion: string) => {
    await viewerAction(page, "Animate");
    await pick(page, "Custom…");
    const dialog = page.getByRole("dialog", { name: "Custom Motion" });
    await dialog.getByRole("textbox", { name: "Motion" }).fill(motion);
    await dialog.getByRole("button", { name: "Animate", exact: true }).click();
    await expect(review.getByText("Writing Prompt…", { exact: true })).toBeVisible();
  };
  const written = (url: URL) => url.pathname === "/api/assistant/animate/prompts";
  const slow = await holdFirst(page, written, { prompts: [{ prompt: "the kite climbs slowly" }] });
  await start("the kite climbs");
  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(review).toBeHidden();
  const next = await holdFirst(page, written, {
    prompts: [{ prompt: "the kite dives to the sand" }],
  });
  await start("the kite dives");
  await slow.answer();
  const prompt = review.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(review.getByText("Writing Prompt…", { exact: true })).toBeVisible();
  await expect(prompt).toHaveValue("");
  await next.answer();
  await expect(prompt).toHaveValue("the kite dives to the sand");
});

test("A clip's Extend offers what happens next and ideas of its own, an image's Animate doesn't @shared", async ({
  page,
  request,
}) => {
  const [clip] = (
    await generate(request, { prompt: unique("A creek in flood") }, "done", {
      kind: "video",
      model: "fixture-video",
    })
  ).results;
  const [image] = (await generate(request, { prompt: unique("A creek at rest") })).results;
  await page.route(/\/api\/assistant\/next-steps\/\d+\?.*mode=animate/, (route) =>
    route.fulfill({
      json: { motion: [{ label: "Bank Gives Way", request: "The bank slides into the water." }] },
    }),
  );
  await open(page, `/videos/${clip}`);
  await viewerReady(page);
  await viewerAction(page, "Extend");
  await expect(
    page.getByRole("menuitem", { name: "What Happens Next", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Bank Gives Way/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await open(page, `/images/${image}`);
  await viewerReady(page);
  await viewerAction(page, "Animate");
  await expect(page.getByRole("menuitem", { name: /^Bank Gives Way/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "What Happens Next", exact: true })).toHaveCount(
    0,
  );
});
