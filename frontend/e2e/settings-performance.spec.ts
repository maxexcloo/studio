import type { Page } from "@playwright/test";

import { expect, open, test } from "./fixtures";

/** Stands in for what Studio can run, is running and has measured; a run asked for waits from then on. */
async function benchmarks(page: Page, results: object[] = []) {
  const asked: { model: string; quick: boolean; suite?: string }[] = [];
  const runner = () => ({
    installed: ["betterbench", "mediabench", "qualitybench"],
    runs: asked.map((run, i) => ({
      ...run,
      at: Date.UTC(2026, 11, 26, 6, 0, 0),
      id: i + 1,
      modelName: "Fixture Image",
      requester: "Ada",
      status: "queued",
      suite: run.suite ?? "mediabench",
    })),
  });
  await page.route("**/api/admin/benchmarks", (route) =>
    route.fulfill({ json: { results, runner: runner() } }),
  );
  await page.route("**/api/admin/benchmarks/run", (route) => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({ json: runner() });
  });
  return asked;
}
const result = (id: number, model: string, modelName: string) => ({
  id,
  metrics: { seconds: 3.9 },
  model,
  modelName,
  provider: "radiance",
  ranAt: Date.UTC(2026, 11, 26, 6, 0, 0),
  score: 8,
  suite: "mediabench",
});

test("Performance opens a benchmark result's Details modal with raw JSON and Export JSON @shared", async ({
  page,
}) => {
  await page.route("**/api/admin/benchmarks", (route) =>
    route.fulfill({
      json: {
        results: [
          {
            id: 42,
            suite: "qualitybench",
            model: "fixture-chat",
            modelName: "Fixture Chat",
            provider: "radiance",
            reasoning: "on",
            version: "1.0",
            score: 88.5,
            metrics: { decodeMedian: 42.1, ttftMs: 180 },
            tasks: { reasoning: 91.2 },
            ranAt: Date.UTC(2026, 11, 26, 6, 0, 0),
          },
        ],
        runner: { installed: ["qualitybench"], runs: [] },
      },
    }),
  );
  await page.route("**/api/admin/benchmarks/42", (route) =>
    route.fulfill({
      json: {
        id: 42,
        suite: "qualitybench",
        model: "fixture-chat",
        modelName: "Fixture Chat",
        details: { suite: "qualitybench", tasks: { reasoning: 91.2 } },
      },
    }),
  );
  await open(page, "/administration/performance");
  const qualityBench = page.locator("section", {
    has: page.getByRole("heading", { name: "QualityBench", exact: true }),
  });
  await qualityBench.getByRole("button", { name: "Details", exact: true }).click();
  const modal = page.getByRole("dialog").filter({
    has: page.getByRole("heading", { name: "Fixture Chat", exact: true }),
  });
  await expect(modal).toBeVisible();
  await expect(modal.getByText("Raw Results", { exact: true })).toBeVisible();
  await expect(modal.getByText('"reasoning": 91.2')).toBeVisible();
  await expect(modal.getByRole("button", { name: "Export JSON", exact: true })).toBeEnabled();
  await modal.getByRole("button", { name: "Done", exact: true }).click();
  await expect(modal).toBeHidden();
});

test("Performance's search shows its own words whole beside the count @shared", async ({
  page,
}) => {
  await open(page, "/administration/performance");
  const search = page.getByRole("textbox", { name: "Search Models", exact: true });
  await expect(search).toBeVisible();
  const { room, words } = await search.evaluate((el: HTMLInputElement) => {
    const style = getComputedStyle(el);
    const ink = document.createElement("canvas").getContext("2d")!;
    ink.font = style.font;
    return {
      room: el.offsetWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      words: ink.measureText(el.placeholder).width,
    };
  });
  expect(room).toBeGreaterThanOrEqual(words);
});

test("A model's menu opens Performance's dialog with it picked, and says while one waits @shared", async ({
  page,
}) => {
  const asked = await benchmarks(page);
  await open(page, "/administration/models");
  const more = page.getByRole("button", { name: "More for Fixture Image", exact: true });
  await more.click();
  await page.getByRole("menuitem", { name: /^Benchmark…/ }).click();
  const dialog = page.getByRole("dialog", { name: "Run Benchmark", exact: true });
  await expect(dialog.getByRole("switch", { name: "Quick" })).toBeChecked();
  // Only what takes an image model is offered.
  await expect(dialog.getByRole("button", { name: "Run QualityBench", exact: true })).toHaveCount(
    0,
  );
  await dialog.getByRole("button", { name: "Run MediaBench", exact: true }).click();
  const chooser = page.getByRole("dialog", { name: "Choose Models", exact: true });
  await expect(chooser.locator("[aria-pressed=true]")).toHaveText("Fixture Image");
  await chooser.getByRole("button", { name: "Run", exact: true }).click();
  await expect
    .poll(() => asked)
    .toEqual([{ model: "fixture-image", quick: true, suite: "mediabench" }]);
  await expect(dialog.getByText(/Waiting/).first()).toBeVisible();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toBeHidden();
  await more.click();
  const item = page.getByRole("menuitem", { name: /^Benchmark…/ });
  await expect(item).toContainText("A benchmark is waiting.");
  await expect(item).toBeDisabled();
});

test("Several selected models open Performance's dialog with all of them picked @shared", async ({
  page,
}) => {
  await benchmarks(page);
  await open(page, "/administration/models");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  // By its whole name, as Fixture Video Frames is listed too.
  for (const name of ["Fixture Image", "Fixture Video"])
    await page
      .getByRole("button", { name: new RegExp(`^${name}`) })
      .filter({ has: page.getByText(name, { exact: true }) })
      .click();
  await page
    .getByRole("toolbar", { name: "Selection", exact: true })
    .getByRole("button", { name: "Benchmark", exact: true })
    .click();
  await page.getByRole("button", { name: "Run MediaBench", exact: true }).click();
  const chooser = page.getByRole("dialog", { name: "Choose Models", exact: true });
  await expect(chooser.locator("[aria-pressed=true]")).toHaveText([
    "Fixture Image",
    "Fixture Video",
  ]);
});

test("A model leads to its own results in Performance, and a result to its model @shared", async ({
  page,
}) => {
  await benchmarks(page, [
    result(1, "fixture-image", "Fixture Image"),
    result(2, "fixture-video", "Fixture Video"),
  ]);
  await open(page, "/administration/models");
  await page.getByRole("button", { name: "More for Fixture Image", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Show in Performance/ }).click();
  await expect(page).toHaveURL(/\/administration\/performance\?model=fixture-image$/);
  const media = page.locator("section", {
    has: page.getByRole("heading", { name: "MediaBench", exact: true }),
  });
  await expect(media.getByText("Fixture Image", { exact: true })).toBeVisible();
  await expect(media.getByText("Fixture Video", { exact: true })).toHaveCount(0);
  await media.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("link", { name: "Library Record", exact: true }).click();
  await expect(
    page
      .getByRole("dialog", { name: /Model$/ })
      .getByRole("textbox", { name: "Name", exact: true }),
  ).toHaveValue("Fixture Image");
});

test("Performance lists every model again once a model's chip is removed @shared", async ({
  page,
}) => {
  await benchmarks(page, [
    result(1, "fixture-image", "Fixture Image"),
    result(2, "fixture-video", "Fixture Video"),
  ]);
  await open(page, "/administration/performance?model=fixture-image");
  const media = page.locator("section", {
    has: page.getByRole("heading", { name: "MediaBench", exact: true }),
  });
  await expect(media.getByText("Fixture Video", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Remove Fixture Image", exact: true }).click();
  await expect(media.getByText("Fixture Video", { exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/model=/);
});
