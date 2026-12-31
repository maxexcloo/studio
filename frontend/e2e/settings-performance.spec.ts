import { expect, open, test } from "./fixtures";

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
      room: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      words: ink.measureText(el.placeholder).width,
    };
  });
  expect(room).toBeGreaterThanOrEqual(words);
});
