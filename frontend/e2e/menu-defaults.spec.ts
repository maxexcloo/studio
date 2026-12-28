import { expect, generate, open, test, unique } from "./fixtures";
import { action, openResults, pick, tile, viewerReady } from "./helpers";

// Each row that opens a menu runs a default from its own label.

test.use({ serviceWorkers: "block" });

test("Animate's label on a selection writes every item's own motion, with no template @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A default lantern");
  const ids = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const id of ids) await tile(page, id!).click();
  await tile(page, ids[0]!).click({ button: "right" });
  // The label runs once its menu's code has arrived.
  await expect(page.getByRole("menuitem", { name: "More in Animate", exact: true })).toBeVisible();
  await page.route("**/api/plugins/chat/animate", (route) =>
    route.fulfill({ json: { prompts: [], jobs: [] } }),
  );
  const sent = page.waitForRequest("**/api/plugins/chat/animate");
  await page.getByRole("menuitem", { name: "Animate", exact: true }).click();
  const body = (await sent).postDataJSON() as { ids: number[]; theme?: string };
  expect(body.ids.toSorted()).toEqual(ids.toSorted());
  expect(body.theme).toBeUndefined();
});

test("Add Variant's label adds the first on a new seed @shared", async ({ page, request }) => {
  const mediaIds = [];
  for (const words of ["A default jetty", "A default pier"])
    mediaIds.push((await generate(request, { prompt: unique(words) })).results[0]!);
  const made = await request.post("/api/plugins/compare/comparisons", {
    data: { title: unique("Default Pair"), mediaIds },
  });
  const { id } = (await made.json()) as { id: number };
  await open(page, `/compare/${id}`);
  await page
    .getByRole("dialog", { name: "Comparison", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .first()
    .click();
  const path = `**/api/plugins/compare/comparisons/${id}/variants`;
  await page.route(path, (route) => route.fulfill({ status: 202, json: { id, jobIds: [] } }));
  const sent = page.waitForRequest(path);
  await pick(page, "Add Variant");
  const { variants } = (await sent).postDataJSON() as { variants: { label: string }[] };
  expect(variants.map((v) => v.label)).toEqual([expect.stringMatching(/^Seed \d+$/)]);
});

test("Run Again's label sings a song again on its own model, though another could @shared", async ({
  page,
  request,
}) => {
  const [clip] = (
    await generate(request, { prompt: unique("Default Bells"), instructions: "Folk" }, "done", {
      kind: "audio",
      model: "fixture-music",
    })
  ).results;
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const music = body.data.find((m: { id: string }) => m.id === "fixture-music");
    body.data.push({ ...music, id: "fixture-music-two", name: "Fixture Music Two" });
    await route.fulfill({ response, json: body });
  });
  await open(page, `/audio/${clip}`);
  await viewerReady(page);
  await action(page, "Recreate").click();
  // The other model is Try a Model's, and a song records no seed to keep.
  await expect(page.getByRole("menuitem", { name: "Try a Model", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "More in Run Again", exact: true })).toHaveCount(
    0,
  );
  await page.route("**/api/jobs", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/jobs"));
  await pick(page, "Run Again");
  expect((await sent).postDataJSON()).toMatchObject({ kind: "audio", model: "fixture-music" });
});
