import { expect, openDetails, test, unique } from "./fixtures";

// The spec names a fake model in the Library, then reads that name where Studio shows the model.
// No other spec names fixture-video-frames.
const model = "fixture-video-frames";
const name = "Keyframe Motion";

// A record another project already wrote refuses the unversioned write but holds the name.
test.beforeEach(async ({ request }) => {
  const path = `/api/plugins/library/items/models/${model}`;
  const saved = await request.put(path, { data: { name, data: { kind: "video" } } });
  if (!saved.ok())
    expect(((await (await request.get(path)).json()) as { name: string }).name).toBe(name);
});

test("Workers names a model by its Library record and keeps its ID beside it", async ({ page }) => {
  await page.goto("/settings#workers");
  const workers = page.getByRole("region", { name: "Settings: Workers", exact: true });
  await workers
    .getByRole("region", { name: "Models", exact: true })
    .getByRole("button", { name: /^Show More/ })
    .click();
  const row = workers
    .getByRole("table", { name: "Models", exact: true })
    .getByRole("row", { name, exact: true });
  await expect(row).toContainText(model);
});

test("Details › Model names a result's model by its Library record", async ({ page, request }) => {
  const prompt = unique("A named model's tide");
  const job = (await (
    await request.post("/api/jobs", { data: { kind: "video", model, request: { prompt } } })
  ).json()) as { id: number };
  let media: number | undefined;
  await expect
    .poll(async () => {
      const done = (await (await request.get(`/api/jobs/${job.id}`)).json()) as {
        results?: { id: number }[];
      };
      media = done.results?.[0]?.id;
      return media;
    })
    .toBeDefined();
  await page.goto(`/videos/${media}`);
  const details = await openDetails(page, prompt);
  await expect(details.getByText(name, { exact: true })).toBeVisible();
  await expect(details.getByText(model, { exact: true })).toBeVisible();
});
