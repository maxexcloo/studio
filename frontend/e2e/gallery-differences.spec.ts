import { randomUUID } from "node:crypto";

import { expect, generate, test } from "./fixtures";

test("Related neighbours name what sets each apart under its tile", async ({ page, request }) => {
  // A word only this spec's prompts share, so its search shows them alone and in order.
  const word = `differences${randomUUID().slice(0, 8)}`;
  const kettle = `A chipped blue kettle ${word}`;
  const run = { prompt: kettle, seed: 5, size: "1024x768" };
  await generate(request, { prompt: `A misty pine forest ${word}`, count: 2, seed: 6 });
  await generate(request, { prompt: `A red bicycle ${word}`, seed: 7 });
  await generate(request, run);
  for (const strength of [1.8, 0.8])
    await generate(request, { ...run, loras: [{ name: "realistic-snapshot", strength }] });
  await page.goto(`/images?q=${word}`);
  const pictures = page.locator('[data-gallery-view] button[data-media-id^="m"]');
  // The batch and the bicycle show too, without lines.
  await expect(pictures).toHaveCount(6);
  const lines = page.locator('[data-gallery-view] button[data-media-id^="m"] + p');
  await expect(lines).toHaveText(["Realistic Snapshot 0.8", "Realistic Snapshot 1.8", "No LoRA"]);
  // The line sits under its tile, never over the picture.
  const picture = await pictures.first().boundingBox();
  expect((await lines.first().boundingBox())!.y).toBeGreaterThanOrEqual(
    picture!.y + picture!.height - 1,
  );
});

test("LoRA runs over two prompts that interleave are each named", async ({ page, request }) => {
  const word = `interleaved${randomUUID().slice(0, 8)}`;
  const prompts = [`A pale stone jug ${word}`, `A dark stone jug ${word}`];
  // Each LoRA setting runs both prompts, so the gallery lists the prompts alternately.
  for (const loras of [[], [{ name: "realistic-snapshot", strength: 0.8 }]])
    for (const [index, prompt] of prompts.entries())
      await generate(request, { prompt, seed: index + 1, ...(loras.length && { loras }) });
  await page.goto(`/images?q=${word}`);
  const lines = page.locator('[data-gallery-view] button[data-media-id^="m"] + p');
  await expect(lines).toHaveText([
    "Realistic Snapshot 0.8",
    "Realistic Snapshot 0.8",
    "No LoRA",
    "No LoRA",
  ]);
});
