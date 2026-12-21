import { expect, open, ownAppearance, test } from "./fixtures";

for (const width of [1440, 1920, 2560])
  test(`Fixed Width holds the shell to its centred column at ${width} px @shared`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await ownAppearance(page, { width: "fixed" });
    await open(page, "/images");
    const composer = page.getByRole("form", { name: "Composer", exact: true });
    await expect(composer).toBeVisible();
    const column = await page.evaluate(
      () => 100 * parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    const shell = (await page.locator("[data-shell]").boundingBox())!;
    expect(Math.round(shell.width)).toBe(Math.min(width, column));
    expect(Math.round(shell.x)).toBe(Math.max(0, (width - column) / 2));
    const box = (await composer.boundingBox())!;
    expect(Math.round(box.x + box.width / 2)).toBe(width / 2);
  });

test("Full Width leaves the shell the whole window @shared", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1000 });
  await ownAppearance(page, { width: "full" });
  await open(page, "/images");
  await expect(page.getByRole("form", { name: "Composer", exact: true })).toBeVisible();
  const shell = (await page.locator("[data-shell]").boundingBox())!;
  expect([shell.x, shell.width]).toEqual([0, 2560]);
});
