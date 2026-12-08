import { expect, generate, openDetails, test, unique, upload, viewer } from "./fixtures";

test("Upscale runs with its remembered settings, then Show Upscale and Compare Upscale use the copy", async ({
  page,
  request,
}) => {
  // 2K is twice this, within the four times an upscale may enlarge.
  const name = `${unique("Reef")}.png`;
  const media = await upload(request, name, [40, 150, 170], [1024, 768]);
  await page.goto(`/images/${media}`);
  const upscale = viewer(page).getByRole("button", { name: "Upscale", exact: true });
  const menu = page.getByRole("menu", { name: "Upscale", exact: true });
  await upscale.click();
  await menu.getByText("2K", { exact: true }).click();
  await menu.getByText("Fixture SeedVR2", { exact: true }).click();
  const queued = page.waitForRequest(
    (sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/api/jobs",
  );
  await menu.getByRole("menuitem", { name: "Upscale", exact: true }).click();
  expect((await queued).postDataJSON()).toEqual({
    kind: "upscale",
    model: "fixture-seedvr2",
    parentId: media,
    request: { target: 2048 },
  });

  // Once saved, the upscale shows in the original's place. Radiance upscales one image at a
  // time, so this waits behind any other spec's upscale.
  await expect(upscale).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
  const { upscaleId } = await (await request.get(`/api/media/${media}`)).json();
  const picture = viewer(page)
    .getByRole("button", { name: "Change Image Zoom", exact: true })
    .locator("img");
  await expect(picture).toHaveAttribute("src", new RegExp(`/api/media/${upscaleId}/file`));
  // Details › Output describes the copy shown, with the size the original was made at.
  const details = await openDetails(page, name);
  await expect(details.getByRole("row", { name: "Original Size 1024 × 768" })).toBeVisible();
  await expect(details.getByRole("row", { name: "Dimensions 1024 × 768" })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();

  await upscale.click();
  await expect(menu.getByRole("radio", { name: "2K", exact: true })).toBeChecked();
  await expect(menu.getByRole("radio", { name: "Fixture SeedVR2", exact: true })).toBeChecked();
  await menu.getByRole("menuitemcheckbox", { name: "Show Upscale", exact: true }).click();
  await expect(upscale).toHaveAttribute("aria-pressed", "false");
  await expect(picture).toHaveAttribute("src", new RegExp(`/api/media/${media}/file`));

  await upscale.click();
  await menu.getByRole("menuitemcheckbox", { name: "Compare Upscale", exact: true }).click();
  await expect(
    viewer(page).getByRole("slider", { name: "Comparison Position", exact: true }),
  ).toBeVisible();
});

test("A video upscales on a model that upscales videos, then Show Upscale plays the copy", async ({
  page,
  request,
}) => {
  const clip = { kind: "video", model: "fixture-video" };
  const [media] = (await generate(request, { prompt: unique("A clip of a reef") }, "done", clip))
    .results;
  await page.goto(`/videos/${media}`);
  const upscale = viewer(page).getByRole("button", { name: "Upscale", exact: true });
  const menu = page.getByRole("menu", { name: "Upscale", exact: true });
  await upscale.click();
  const queued = page.waitForRequest(
    (sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/api/jobs",
  );
  await menu.getByRole("menuitem", { name: "Upscale", exact: true }).click();
  // Only fixture-seedvr2 upscales videos, and a plain upscale doubles.
  expect((await queued).postDataJSON()).toEqual({
    kind: "upscale",
    model: "fixture-seedvr2",
    parentId: media,
    request: {},
  });

  await expect(upscale).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
  await upscale.click();
  await expect(menu.getByRole("menuitemcheckbox", { name: "Compare Upscale" })).toHaveCount(0);
  await menu.getByRole("menuitemcheckbox", { name: "Show Upscale", exact: true }).click();
  await expect(upscale).toHaveAttribute("aria-pressed", "false");
});
