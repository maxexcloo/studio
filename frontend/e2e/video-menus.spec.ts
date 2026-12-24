import { expect, generate, open, test, unique } from "./fixtures";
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

  // Review Prompt is on by default, so the change waits for Run.
  await page.route("**/api/plugins/chat/assistant", (route) =>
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
    .getByRole("dialog", { name: "Review Prompt" })
    .getByRole("button", { name: "Run", exact: true })
    .click();
  expect((await sent).postDataJSON()).toMatchObject({
    kind: "video",
    model: "fixture-video-frames",
    action: "edit",
    request: { prompt: "A creek in snow", references: [{ id: clip, role: "video" }] },
  });
});
