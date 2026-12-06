import { expect, generate, test, unique, upload, viewer } from "./fixtures";

test("The viewer fits a large image but never enlarges a small one", async ({ page, request }) => {
  // The fake Radiance's results are 64 × 48.
  const prompt = unique("A small buoy");
  const [small] = (await generate(request, { prompt })).results;
  const large = await upload(request, `${unique("Wide bay")}.png`, [60, 110, 150], [2400, 1600]);
  const picture = (name: string) =>
    viewer(page).getByRole("button", { name: "Change Image Zoom", exact: true }).getByRole("img", {
      name,
      exact: true,
    });

  await page.goto(`/images/${small}`);
  const shown = picture(prompt);
  await expect(shown).toBeVisible();
  await expect
    .poll(() => shown.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  const [natural, box] = await Promise.all([
    shown.evaluate((image: HTMLImageElement) => image.naturalWidth),
    shown.boundingBox(),
  ]);
  expect(box!.width).toBeLessThanOrEqual(natural + 1);

  await page.goto(`/images/${large}`);
  const fitted = picture("Generated Image");
  await expect(fitted).toBeVisible();
  const viewport = page.viewportSize()!;
  await expect
    .poll(async () => {
      const { width, height } = (await fitted.boundingBox())!;
      return width <= viewport.width && height <= viewport.height && width > 100;
    })
    .toBe(true);
});
