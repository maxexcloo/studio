import { expect, test } from "@playwright/test";

import { fixtures, image, stamp } from "./fixtures";

const result = (id: string, prompt: string, settings: Record<string, unknown>) => ({
  id,
  type: "image",
  status: "done",
  prompt,
  url: image,
  thumbnailUrl: image,
  width: 1024,
  height: 1024,
  createdAt: stamp,
  settings: { seed: 274126, steps: 25, profileName: "Moss Quality", loras: [], ...settings },
});
const kettle = "A chipped blue kettle on a workbench";
const detail = (strength: number) => [{ name: "detail.safetensors", enabled: true, strength }];

test("Gallery names what sets each related result apart under its tile", async ({ page }) => {
  await fixtures(page);
  await page.route("**/api/gallery?**", (route) =>
    route.fulfill({
      json: {
        items: [
          result("lora-low", kettle, { loras: detail(0.6) }),
          result("lora-high", kettle, { loras: detail(0.8) }),
          result("no-lora", kettle, {}),
          result("turbo", kettle, { profileName: "Moss Turbo", steps: 8 }),
          result("unrelated", "A red bicycle against a brick wall", {}),
          result("batch-1", "A misty pine forest", { seed: 1 }),
          result("batch-2", "A misty pine forest", { seed: 2 }),
        ],
        nextCursor: "",
        hasMore: false,
      },
    }),
  );
  await page.goto("/images");
  const line = page.getByText("Detail Slider 0.6 · Moss Quality · 25 Steps", { exact: true });
  await expect(line).toBeVisible();
  await expect(
    page.getByText("Detail Slider 0.8 · Moss Quality · 25 Steps", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("No LoRA · Moss Quality · 25 Steps", { exact: true })).toBeVisible();
  await expect(page.getByText("No LoRA · Moss Turbo · 8 Steps", { exact: true })).toBeVisible();
  // A batch that differs only in its seed, and an unrelated neighbour, show nothing.
  await expect(page.getByText(/^Seed \d/)).toHaveCount(0);
  const tile = await page.locator('[data-media-id="lora-low"]').boundingBox();
  expect((await line.boundingBox())!.y).toBeGreaterThanOrEqual(tile!.y + tile!.height - 1);
});
