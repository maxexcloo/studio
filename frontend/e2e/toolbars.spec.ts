// Toolbars, their menus and tables behave alike on every screen.
import type { Page } from "@playwright/test";

import { expect, open, settled, test } from "./fixtures";

/** The toolbar's icon buttons left to right, then its main button, by name. */
const order = (page: Page, main: string) =>
  page.evaluate((main) => {
    const last = [...document.querySelectorAll("button")].find(
      (b) =>
        b.checkVisibility() && (b.getAttribute("aria-label") ?? b.textContent?.trim()) === main,
    )!;
    const row = last.closest(".\\@container")!;
    return [...row.querySelectorAll("button")]
      .filter((b) => b.checkVisibility())
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
      .map((b) => b.getAttribute("aria-label") ?? b.textContent!.trim())
      .filter((name) => ["Import Record", "More", "Select", "Sort", main].includes(name));
  }, main);

test("Library toolbars go Sort, Select, other actions, More, then the main button @shared", async ({
  page,
}) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  for (const [path, main, middle] of [
    ["loras", "New LoRA", "More"],
    ["models", "New Model", "More"],
    ["templates", "New Template", "Import Record"],
  ] as const) {
    await open(page, `/administration/${path}`);
    await expect(page.getByRole("button", { name: main, exact: true })).toBeVisible();
    await settled(page);
    expect(await order(page, main), path).toEqual(["Sort", "Select", middle, main]);
  }
});

test("Check for Updates leads the LoRAs' menu over a divider @shared", async ({ page }) => {
  await open(page, "/administration/loras");
  await page.getByRole("button", { name: "More", exact: true }).click();
  const rows = page.getByRole("menuitem");
  await expect(rows.first()).toHaveAccessibleName(/^Check for Updates/);
  await expect(rows.nth(1)).toHaveAccessibleName("Browse Civitai");
  await expect(page.getByRole("menu").getByRole("separator").first()).toBeVisible();
});

test("Pressing a table's sorted column again reverses it @shared", async ({ page }) => {
  await page.route("**/api/usage-statistics?**", (route) =>
    route.fulfill({
      json: [3, 1, 2].map((n) => ({
        completed: n,
        day: "2026-12-01",
        failed: 0,
        kind: "image",
        marked: 0,
        milliseconds: n * 1000,
        model: `fixture-${n}`,
        modelName: `Fixture ${n}`,
        origin: "composer",
        outputs: n * 10,
        provider: "radiance",
        starred: 0,
      })),
    }),
  );
  await open(page, "/administration/usage");
  const table = page.getByRole("table").first();
  const names = () => table.locator("tbody tr td:first-child > div:first-child").allTextContents();
  const heading = (name: string) => table.getByRole("columnheader", { name });
  await expect(heading("Results")).toHaveAttribute("aria-sort", "descending");
  await expect.poll(names).toEqual(["Fixture 3", "Fixture 2", "Fixture 1"]);
  await table.getByRole("button", { name: "Results", exact: true }).click();
  await expect(heading("Results")).toHaveAttribute("aria-sort", "ascending");
  await expect.poll(names).toEqual(["Fixture 1", "Fixture 2", "Fixture 3"]);
  await table.getByRole("button", { name: "Model", exact: true }).click();
  await expect(heading("Model")).toHaveAttribute("aria-sort", "ascending");
  await table.getByRole("button", { name: "Model", exact: true }).click();
  await expect(heading("Model")).toHaveAttribute("aria-sort", "descending");
  await expect.poll(names).toEqual(["Fixture 3", "Fixture 2", "Fixture 1"]);
});

test("Run All runs every benchmark on the models picked @shared", async ({ page }) => {
  const asked: unknown[] = [];
  // The fixture server has one benchmark, and Run All shows from two.
  await page.route("**/api/admin/benchmarks", (route) =>
    route.fulfill({
      json: { results: [], runner: { installed: ["mediabench", "qualitybench"], runs: [] } },
    }),
  );
  await page.route("**/api/admin/benchmarks/run", async (route) => {
    asked.push(route.request().postDataJSON());
    await route.fulfill({ status: 202, json: { installed: [], runs: [] } });
  });
  await open(page, "/administration/performance");
  await page.getByRole("button", { name: "Run Benchmark", exact: true }).click();
  await page.getByRole("button", { name: "Run All", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Choose Models", exact: true });
  await dialog.getByText("Fixture Image", { exact: true }).click();
  await dialog.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => asked).toEqual([{ model: "fixture-image", quick: true }]);
});
