import { expect, test, unique, upload, viewer } from "./fixtures";

test("U upscales the shown image, then shows the original again @shared", async ({
  page,
  request,
}) => {
  const media = await upload(request, `${unique("Lagoon")}.png`, [60, 140, 120], [1024, 768]);
  await page.goto(`/images/${media}`);
  const upscale = viewer(page).getByRole("button", { name: "Upscale", exact: true });
  await expect(upscale).toBeEnabled();
  await viewer(page).getByRole("button", { name: "Change Image Zoom", exact: true }).focus();
  const queued = page.waitForRequest(
    (sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/api/jobs",
  );
  await page.keyboard.press("u");
  expect((await queued).postDataJSON()).toMatchObject({ kind: "upscale", parentId: media });
  // Radiance upscales one image at a time, so this waits behind any other spec's upscale.
  await expect(upscale).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
  await page.keyboard.press("u");
  await expect(upscale).toHaveAttribute("aria-pressed", "false");
});
