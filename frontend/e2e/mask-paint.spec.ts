import type { Page } from "@playwright/test";

import { expect, isPhone, open, test } from "./fixtures";

/** Opens the mask editor on the first picture. */
async function mask(page: Page) {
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
  // At its tick, as a phone's Preview button reaches a small tile's middle.
  await pictures
    .locator("button[aria-pressed=false]")
    .first()
    .click({ position: { x: 16, y: 16 } });
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Paint Mask", exact: true }).click();
  return page.getByRole("dialog", { name: "Mask", exact: true });
}

test("Painting a mask paints under the pointer and leaves the picture in place", async ({
  page,
  browserName,
}) => {
  const editor = await mask(page);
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

test("A press alone paints a dot @shared", async ({ page }) => {
  const canvas = (await mask(page)).locator("canvas");
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
  await canvas.click();
  expect(
    await canvas.evaluate(
      (c: HTMLCanvasElement) =>
        c.getContext("2d")!.getImageData(c.width / 2, c.height / 2, 1, 1).data[3],
    ),
  ).toBeGreaterThan(0);
});

test("Space, the middle button and a sideways swipe pan a large picture without painting, and its mask keeps its size @shared", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const draw = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      document.body.dataset.sent = `${this.width}x${this.height}`;
      return draw.apply(this, args);
    };
  });
  await page.route(/\/api\/media\/\d+\/file$/, (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="2048"><rect width="100%" height="100%" fill="grey"/></svg>',
    }),
  );
  const editor = await mask(page);
  const canvas = editor.locator("canvas");
  // The mask is painted at 2048 px on its longest side.
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => c.width)).toBe(2048);
  const view = () => canvas.evaluate((c) => c.parentElement!.style.transform);
  const painted = () =>
    canvas.evaluate((c: HTMLCanvasElement) =>
      c
        .getContext("2d")!
        .getImageData(0, 0, c.width, c.height)
        .data.some((v, i) => i % 4 === 3 && v > 0),
    );
  const box = (await canvas.boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  const drag = async (button: "left" | "middle") => {
    await page.mouse.move(x, y);
    await page.mouse.down({ button });
    await page.mouse.move(x - 60, y - 30, { steps: 3 });
    await page.mouse.up({ button });
  };
  await page.mouse.move(x, y);
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -100);
  let before = await view();

  await page.keyboard.down("Space");
  await drag("left");
  await page.keyboard.up("Space");
  expect(await view()).not.toBe(before);
  before = await view();
  await drag("middle");
  expect(await view()).not.toBe(before);
  before = await view();
  await page.mouse.wheel(-80, 5);
  await expect.poll(view).not.toBe(before);
  expect(await painted()).toBe(false);

  await drag("left");
  expect(await painted()).toBe(true);
  await editor.getByRole("button", { name: "Use", exact: true }).click();
  // Studio sends the mask at the picture's own size.
  await expect(page.locator("body")).toHaveAttribute("data-sent", "4096x2048");
});
