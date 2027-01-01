import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { openResults, tile, touchDrag, viewerReady } from "./helpers";

test.beforeEach(({ page }) => {
  test.skip(!isPhone(page), "How a phone's gallery and viewer fit");
});

test("Pulling the gallery down reads its items again", async ({ page, request }) => {
  const prompt = unique("A pulled net");
  const { results } = await generate(request, { prompt });
  await openResults(page, prompt);
  await expect(tile(page, results[0]!)).toBeVisible();
  const read = page.waitForRequest((r) => {
    const { pathname, searchParams } = new URL(r.url());
    return pathname === "/api/media" && searchParams.get("q") === prompt;
  });
  await touchDrag(page, [195, 250], [195, 550]);
  await read;
});

test("A tile puts its LoRAs under its model, and the viewer's bar keeps one height with them or without", async ({
  page,
  request,
}) => {
  const prompt = unique("A tide chart");
  // A lone result fills the row, so two make narrow tiles. The other has a prompt of its own, as in one
  // run the LoRA would set this tile apart, which a badge says in place of its caption.
  const [plain] = (await generate(request, { prompt: `${prompt}, at dusk` })).results;
  const { results } = await generate(request, { prompt });
  const id = results[0]!;
  await page.route(/\/api\/events/, () => {});
  await page.route(/\/api\/media[?/]/, async (route) => {
    const response = await route.fetch();
    if (!response.headers()["content-type"]?.includes("json")) return route.fulfill({ response });
    const json = await response.json();
    for (const m of json.items ?? [json]) {
      if (m.id !== id) continue;
      m.title = "Tide Chart";
      m.settings = { ...m.settings, loras: [{ name: "ink", strength: 0.8 }] };
      m.loraNames = { ink: "Harbour Ink" };
    }
    await route.fulfill({ response, json });
  });
  await openResults(page, prompt, 2);
  const model = tile(page, id).getByText("Fixture Image", { exact: true }).last();
  const lora = tile(page, id).getByText("0.8 Harbour Ink", { exact: true });
  await expect(lora).toBeVisible();
  const above = (await model.boundingBox())!;
  expect((await lora.boundingBox())!.y).toBeGreaterThanOrEqual(above.y + above.height - 1);
  await open(page, `/images/${id}`);
  await viewerReady(page);
  // Its LoRAs have a line of their own, which cuts short rather than wrapping.
  const header = page.locator("[data-viewer] header[data-chrome]").first();
  const line = header.getByText("0.8 Harbour Ink", { exact: true });
  await expect(line).toBeVisible();
  const lines = await line.evaluate(
    (el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
  );
  expect(Math.round(lines)).toBe(1);
  const { height } = (await header.boundingBox())!;
  await open(page, `/images/${plain}`);
  await viewerReady(page);
  await expect(header.getByText("Fixture Image")).toBeVisible();
  expect((await header.boundingBox())!.height).toBeCloseTo(height, 0);
});
