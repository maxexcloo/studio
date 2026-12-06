import { expect, generate, test, unique } from "./fixtures";

test("Comparison Status shows only once a comparison would narrow the gallery @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A compared teacup");
  const { results } = await generate(request, { prompt, n: 3 });
  await page.goto("/images");
  await page.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(prompt);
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
