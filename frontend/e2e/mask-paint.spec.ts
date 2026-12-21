import { expect, isPhone, open, test } from "./fixtures";

test("Painting a mask paints under the pointer and leaves the picture in place", async ({
  page,
  browserName,
}) => {
  await open(page, "/create");
  if (isPhone(page))
    await expect(page.getByRole("dialog", { name: "Composer", exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: /Fixture Image/ })
    .first()
    .click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill("Fixture Inpaint");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await page.getByRole("button", { name: "References", exact: true }).click();
  const pictures = page.getByRole("group", { name: "Pictures", exact: true });
  await pictures.locator("button[aria-pressed=false]").first().click();
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Paint Mask", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Mask", exact: true });
  const canvas = editor.locator("canvas");
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
  const picture = editor.getByRole("img", {
    name: "Picture to edit",
    exact: true,
  });
  const before = (await picture.boundingBox())!;
  const box = (await canvas.boundingBox())!;
  const y = box.y + box.height / 2;
  const path = [0.3, 0.4, 0.5, 0.6, 0.7].map((f) => ({
    x: box.x + box.width * f,
    y,
  }));

  if (isPhone(page) && browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    const touch = (
      type: "touchStart" | "touchMove" | "touchEnd",
      points: { x: number; y: number }[],
    ) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
    await touch("touchStart", [path[0]]);
    for (const p of path.slice(1)) await touch("touchMove", [p]);
    await touch("touchEnd", []);
  } else {
    // WebKit has no touch input to drive, so its phones drag with a mouse.
    await page.mouse.move(path[0].x, path[0].y);
    await page.mouse.down();
    for (const p of path.slice(1)) await page.mouse.move(p.x, p.y, { steps: 3 });
    await page.mouse.up();
  }

  expect(await picture.boundingBox()).toEqual(before);
  // Every point the pointer crossed is painted, and the canvas's far corners are not.
  const alphas = await canvas.evaluate(
    (c: HTMLCanvasElement, { points, box }) => {
      const ctx = c.getContext("2d")!;
      const px = (p: { x: number; y: number }) =>
        ctx.getImageData(
          Math.floor(((p.x - box.x) * c.width) / box.width),
          Math.floor(((p.y - box.y) * c.height) / box.height),
          1,
          1,
        ).data[3];
      return {
        path: points.map(px),
        corners: [
          px({ x: box.x + 1, y: box.y + 1 }),
          px({ x: box.x + box.width - 1, y: box.y + box.height - 1 }),
        ],
      };
    },
    { points: path, box },
  );
  expect(alphas.path.every((a) => a > 0)).toBe(true);
  expect(alphas.corners).toEqual([0, 0]);
});
