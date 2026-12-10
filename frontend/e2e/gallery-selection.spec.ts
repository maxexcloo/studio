import { chooseView, expect, generate, test, tile, unique, upload } from "./fixtures";

test("Select All covers matches not loaded yet @shared", async ({ page, request }) => {
  const prompt = unique("A selected cairn");
  await generate(request, { prompt, count: 3 });
  // One page of two that never continues, so the gallery has loaded fewer items than match.
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("cursor")) return new Promise<void>(() => {});
    url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });
  await page.goto("/images");
  await page.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(prompt);
  await expect(tile(page, prompt)).toHaveCount(2);
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: "Select All", exact: true }).click();
  await expect(page.getByText("3 Selected", { exact: true })).toBeVisible();
  const liked = page.waitForRequest(
    (sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/api/media/bulk",
  );
  await page
    .getByRole("group", { name: "Selected Item Actions", exact: true })
    .getByRole("button", { name: "Like", exact: true })
    .click();
  expect((await liked).postDataJSON()).toMatchObject({ action: "star" });
  expect((await liked).postDataJSON().ids).toHaveLength(3);
});

test("Recreate runs a mixed selection and leaves its uploads out @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A recreated reed");
  const { results } = await generate(request, { prompt });
  const uploaded = await upload(request, `${unique("Reed")}.png`, [90, 120, 80]);
  const name = unique("Reeds");
  await request.post("/api/gallery/collections", {
    data: { name, mediaIds: [results[0], uploaded] },
  });
  await page.goto("/images");
  await chooseView(page, name);
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: "Select All", exact: true }).click();
  await expect(page.getByText("2 Selected", { exact: true })).toBeVisible();
  const queued = page.waitForRequest(
    (sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/api/media/recreate",
  );
  await page
    .getByRole("group", { name: "Selected Item Actions", exact: true })
    .getByRole("button", { name: "Recreate", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Recreate", exact: true }).click();
  expect((await queued).postDataJSON().ids).toEqual([results[0]]);
  await expect(page.getByText("Left out 1 upload with no prompt.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Select All", exact: true })).toBeHidden();
});

test("Right-clicking an unfinished tile starts selecting with it @shared", async ({ page }) => {
  const prompt = unique("A waiting kiln");
  // The fake Radiance finishes at once, so the queue's list also holds a run still waiting.
  await page.route(/\/api\/jobs\?.*status=/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items?: object[] };
    const at = Date.now();
    const waiting = {
      ...{ createdAt: at, updatedAt: at, groupId: 0, id: 2 ** 31 - 2, kind: "image" },
      ...{ model: "fixture-image", origin: "composer", progress: 0, prompt, queuePosition: 1 },
      ...{ results: null, retryable: false, status: "queued" },
    };
    await route.fulfill({ response, json: { ...body, items: [waiting, ...(body.items ?? [])] } });
  });
  await page.goto("/images");
  await page
    .getByRole("button", { name: `Unfinished image: ${prompt}`, exact: true })
    .click({ button: "right" });
  await expect(
    page.getByRole("button", { name: `Select image: ${prompt}`, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("1 Selected", { exact: true })).toBeVisible();
});
