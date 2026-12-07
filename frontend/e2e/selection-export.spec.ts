import { chooseView, expect, test, unique, upload } from "./fixtures";

test("Download packs the upscale of a selected image while Show Upscale is on @shared", async ({
  page,
  request,
}) => {
  const name = unique("Tide pool");
  const media = await upload(request, `${name}.png`, [30, 120, 140], [1024, 768]);
  await request.post("/api/jobs", {
    data: { kind: "upscale", model: "fixture-seedvr2", parentId: media, request: { target: 2048 } },
  });
  // Radiance upscales one image at a time, so this waits behind any other spec's upscale.
  await expect
    .poll(async () => (await (await request.get(`/api/media/${media}`)).json()).upscaleId, {
      timeout: 30_000,
    })
    .toBeTruthy();
  await page.goto("/images");
  await chooseView(page, "Uploads");
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: new RegExp(`^Select image: ${name}`) }).click();
  const exported = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/gallery/export",
  );
  await page
    .getByRole("group", { name: "Selected Item Actions", exact: true })
    .getByRole("button", { name: "Download", exact: true })
    .click();
  const response = await exported;
  expect(response.request().postDataJSON()).toEqual({ ids: [media], upscaled: true });
  expect(response.ok()).toBe(true);
});
