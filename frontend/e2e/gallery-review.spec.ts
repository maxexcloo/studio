import { expect, generate, test, unique } from "./fixtures";

test("Review deals unviewed items and keeps each until its verdict @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A reviewed lighthouse");
  await page.goto("/images/review");
  await expect(
    page.getByRole("button", { name: "Remove Unviewed Filter", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Sort Review", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Select Items", exact: true })).toHaveCount(0);
  await expect(page.getByRole("slider")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(prompt);
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
  await generate(request, { prompt });
  // Showing the card marks it viewed, which leaves none left; the card stays for its verdict.
  await expect(page.getByText("0 Left", { exact: true })).toBeVisible();
  const skip = page.getByRole("button", { name: "Skip", exact: true });
  await expect(skip).toBeVisible();
  await skip.click();
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
  // Skip leaves the item unrated, marked reviewed.
  const [item] = (
    await (await request.get(`/api/media?${new URLSearchParams({ q: prompt })}`)).json()
  ).items as { verdict: string; review: string }[];
  expect(item).toMatchObject({ verdict: "neutral", review: "reviewed" });
});

test("Review's filter leaves out Rating, which Review sets itself @shared", async ({ page }) => {
  await page.goto("/images/review");
  await page.getByRole("button", { name: "Gallery Filters", exact: true }).click();
  const filter = page.getByRole("dialog", { name: "Filter", exact: true });
  await expect(filter.getByRole("radiogroup", { name: "Viewed Status" })).toBeVisible();
  await expect(filter.getByRole("radiogroup", { name: "Rating" })).toHaveCount(0);
});
