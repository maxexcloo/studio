import { expect, test, unique, upload } from "./fixtures";

test("Split's zoom keeps both layers aligned while panning and using its keyboard slider", async ({
  page,
  request,
}, testInfo) => {
  const title = unique("Portrait Pair");
  const mediaIds = [
    await upload(request, "Portrait A.png", [190, 90, 40], [800, 1200]),
    await upload(request, "Portrait B.png", [40, 90, 190], [800, 1200]),
  ];
  const created = await request.post("/api/plugins/compare/comparisons", {
    data: { title, mediaIds },
  });
  const { id } = (await created.json()) as { id: number };
  await page.goto(`/compare/${id}`);
  await page
    .getByRole("radiogroup", { name: "Compare Layout" })
    .getByText("Split", { exact: true })
    .click();
  const viewport = page.locator('[aria-label="Comparison Viewport"]');
  const picture = page.getByRole("button", { name: "Change Comparison Zoom", exact: true });
  const first = page.getByRole("img", { name: "Variant A", exact: true });
  const second = page.getByRole("img", { name: "Variant B", exact: true });
  await expect.poll(() => second.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(800);
  const fitted = async () => {
    const image = (await second.boundingBox())!;
    const frame = (await viewport.boundingBox())!;
    return (
      image.width > 0 &&
      image.x >= frame.x - 1 &&
      image.y >= frame.y - 1 &&
      image.x + image.width <= frame.x + frame.width + 1 &&
      image.y + image.height <= frame.y + frame.height + 1
    );
  };
  await expect.poll(fitted).toBe(true);
  const fitWidth = (await second.boundingBox())!.width;
  await picture.focus();
  await page.keyboard.press("Equal");
  await expect.poll(async () => (await second.boundingBox())!.width).toBeGreaterThan(fitWidth);
  await expect(viewport).toHaveAttribute("data-zoom-mode", "Custom");
  const frame = (await viewport.boundingBox())!;
  // Clear of the divider down the middle.
  await page.mouse.move(frame.x + frame.width / 4, frame.y + frame.height / 4);
  const beforeWheel = (await second.boundingBox())!.width;
  if (testInfo.project.use.browserName === "webkit")
    await page.getByRole("button", { name: "Zoom In", exact: true }).click();
  else {
    // In the page the wheel scrolls it; Control turns it into zoom.
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");
  }
  await expect.poll(async () => (await second.boundingBox())!.width).toBeGreaterThan(beforeWheel);
  const beforePan = (await second.boundingBox())!;
  // Pan from visible image content, clear of the divider across the middle.
  const x = Math.max(frame.x, beforePan.x);
  const y = Math.max(frame.y, beforePan.y);
  const panX = x + (Math.min(frame.x + frame.width, beforePan.x + beforePan.width) - x) / 4;
  const panY = y + (Math.min(frame.y + frame.height, beforePan.y + beforePan.height) - y) / 4;
  await page.mouse.move(panX, panY);
  await page.mouse.down();
  await page.mouse.move(panX + 40, panY + 30, { steps: 4 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const after = (await second.boundingBox())!;
      return Math.abs(after.x - beforePan.x) + Math.abs(after.y - beforePan.y);
    })
    .toBeGreaterThan(5);
  await expect(viewport).toHaveAttribute("data-zoom-mode", "Custom");
  await expect
    .poll(async () => {
      const a = (await first.boundingBox())!;
      const b = (await second.boundingBox())!;
      return Math.max(
        Math.abs(a.x - b.x),
        Math.abs(a.y - b.y),
        Math.abs(a.width - b.width),
        Math.abs(a.height - b.height),
      );
    })
    .toBeLessThan(1);
  const slider = page.getByRole("slider", { name: "Comparison Position", exact: true });
  // Phones reveal the first image from the bottom and move the divider vertically.
  await expect(slider).toHaveAttribute(
    "aria-orientation",
    testInfo.project.use.isMobile ? "vertical" : "horizontal",
  );
  await slider.focus();
  await slider.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuenow", "51");
  await expect(viewport).toHaveAttribute("data-zoom-mode", "Custom");
  // 0 fits from anywhere but the slider, which keeps its own keys.
  await slider.evaluate((node: HTMLElement) => node.blur());
  await page.keyboard.press("Digit0");
  await expect(viewport).toHaveAttribute("data-zoom-mode", "Fit");
  await expect.poll(fitted).toBe(true);
  // 0 fits the picture inside the split; it picks no winner there.
  expect(
    (
      (await (await request.get(`/api/plugins/compare/comparisons/${id}`)).json()) as {
        winnerId?: number;
      }
    ).winnerId,
  ).toBeUndefined();
});
