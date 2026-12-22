import { expect, generate, open, test, unique } from "./fixtures";
import { pick, viewerAction, viewerReady } from "./helpers";

// The Length choice is the account's, so it goes back to the default for the other specs.
test.afterEach(async ({ request }) => {
  await request.patch("/api/preferences", { data: { videoSeconds: 0 } });
});

test("A Length chosen in Animate sticks and reaches the request @shared", async ({
  page,
  request,
}) => {
  const [id] = (await generate(request, { prompt: unique("A kite over dunes") })).results;
  await open(page, `/images/${id}`);
  await viewerReady(page);
  await viewerAction(page, "Animate");
  await pick(page, "Length");
  // The fake video card makes 1 to 10 seconds, so 6 s is one Settings' Defaults doesn't list.
  await page.getByRole("menuitemradio", { name: "6 s", exact: true }).click();
  await page.keyboard.press("Escape");
  await viewerAction(page, "Animate");
  await pick(page, "Length");
  await expect(page.getByRole("menuitemradio", { name: "6 s", exact: true })).toBeChecked();
  await page.keyboard.press("Escape");
  await viewerAction(page, "Animate");
  await pick(page, "Custom…");
  const dialog = page.getByRole("dialog", { name: "Custom Motion" });
  await dialog.getByRole("textbox", { name: "Motion" }).fill("the kite climbs");
  const sent = page.waitForRequest(
    (r) => r.url().endsWith("/api/plugins/chat/animate") && r.method() === "POST",
  );
  await dialog.getByRole("button", { name: "Animate", exact: true }).click();
  // Review Prompt is on by default, so the motion prompt waits for Run, beside the menu's settings.
  const review = page.getByRole("dialog", { name: "Review Prompt" });
  await expect(review.getByRole("button", { name: "Length 6 s" })).toBeVisible();
  await review.getByRole("button", { name: "Run", exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({ seconds: 6 });
});
