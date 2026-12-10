import { chooseView, expect, generate, test, tile, unique } from "./fixtures";

test("Comparison Status shows only once a comparison would narrow the gallery @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A compared teacup");
  const { results } = await generate(request, { prompt, count: 3 });
  // Other specs' comparisons would otherwise count: a collection holds only these three.
  const collection = await request.post("/api/gallery/collections", {
    data: { name: prompt, mediaIds: results },
  });
  expect(collection.ok()).toBe(true);
  await page.goto("/images");
  await chooseView(page, prompt);
  await expect(tile(page, prompt)).toHaveCount(3);
  const filters = page.getByRole("button", { name: "Gallery Filters", exact: true });
  const panel = page.getByRole("dialog", { name: "Filter", exact: true });
  const status = panel.getByText("Comparison Status", { exact: true });
  await filters.click();
  await expect(panel.getByText("Viewed Status", { exact: true })).toBeVisible();
  await expect(status).toBeHidden();
  await page.keyboard.press("Escape");
  const response = await request.post("/api/plugins/compare/comparisons", {
    data: { title: prompt, mediaIds: results.slice(0, 2) },
  });
  expect(response.ok()).toBe(true);
  await filters.click();
  await expect(status).toBeVisible();
});

test("The Models filter groups models by family, builds under Other @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A family teapot");
  await generate(request, { prompt });
  const inpaint = { kind: "image", model: "fixture-inpaint", request: { prompt } };
  expect((await request.post("/api/jobs", { data: inpaint })).ok()).toBe(true);
  await page.goto("/images");
  await page.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(prompt);
  await expect(tile(page, prompt)).toHaveCount(2);
  await page.getByRole("button", { name: "Gallery Filters", exact: true }).click();
  const models = page
    .getByRole("dialog", { name: "Filter", exact: true })
    .getByRole("group", { name: "Models", exact: true });
  // Each family's name heads its models: the seeded Library model's SDXL, then Other.
  await expect(models).toContainText(/SDXL\s*Fixture Image.*Other\s*Fixture Inpaint/s);
});

test("An empty gallery names Radiance's gap and the page that fixes it @shared", async ({
  page,
}) => {
  await page.route(/\/api\/media(\?|$)/, (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/gallery/timeline?**", (route) => route.fulfill({ json: [] }));
  // Other specs' unfinished work would also fill the gallery.
  await page.route("**/api/jobs?**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/models", (route) => route.fulfill({ json: { data: [] } }));
  await page.goto("/images");
  await expect(page.getByText(/Radiance serves no models/)).toBeVisible();
  await page.getByRole("link", { name: "Open Files", exact: true }).click();
  await expect(page).toHaveURL(/\/library#files$/);

  await page.unroute("**/api/models");
  // Studio answers 424 when it cannot reach Radiance; the client does not retry it.
  await page.route("**/api/models", (route) =>
    route.fulfill({ status: 424, json: { error: "Radiance isn't answering" } }),
  );
  await page.goto("/images");
  await expect(page.getByText(/Radiance isn't answering/)).toBeVisible();
  await page.getByRole("link", { name: "Open Configuration", exact: true }).click();
  await expect(page).toHaveURL(/\/settings#configuration$/);
});

test("Work Status hides unfinished work, leaving finished media @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A hidden kettle");
  await generate(request, { prompt });
  await page.route(/\/api\/jobs\?.*status=/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items?: object[] };
    const at = Date.now();
    const waiting = {
      ...{ createdAt: at, updatedAt: at, groupId: 0, id: 2 ** 31 - 1, kind: "image" },
      ...{ model: "fixture-image", origin: "composer", progress: 0, prompt, queuePosition: 1 },
      ...{ results: null, retryable: false, status: "queued" },
    };
    await route.fulfill({ response, json: { ...body, items: [waiting, ...(body.items ?? [])] } });
  });
  await page.goto("/images");
  const work = page.getByRole("button", { name: `Unfinished image: ${prompt}`, exact: true });
  await expect(work).toBeVisible();
  await page.getByRole("button", { name: "Gallery Filters", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Filter", exact: true })
    .getByRole("radiogroup", { name: "Work Status", exact: true })
    .getByText("Finished Only", { exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(work).toBeHidden();
  await expect(tile(page, prompt)).toBeVisible();
});
