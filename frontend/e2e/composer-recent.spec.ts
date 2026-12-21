import { expect, generate, open, test, unique } from "./fixtures";
import { viewerReady } from "./helpers";

test("Recent pins the current prompt from its footer @shared", async ({ page }) => {
  const prompt = unique("A pinned lantern");
  await open(page, "/create");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(prompt);
  await page.getByRole("button", { name: "Recent", exact: true }).click();
  const recent = page.getByRole("dialog", { name: "Recent", exact: true });
  await expect(recent.getByRole("button", { name: "Clear All", exact: true })).toBeVisible();
  await recent.getByRole("button", { name: "Pin Current", exact: true }).click();
  await recent.getByRole("textbox", { name: "Search Recent Prompts", exact: true }).fill(prompt);
  await expect(recent.getByText(prompt, { exact: true })).toBeVisible();
});

test("Recent swaps a replaced draft back in from Earlier Drafts @shared", async ({
  page,
  request,
}) => {
  const typed = unique("A typed harbour"),
    made = unique("A recreated meadow");
  const [id] = (await generate(request, { prompt: made })).results;
  await open(page, "/create");
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true }).first();
  await prompt.fill(typed);
  await open(page, `/images/${id}`);
  await viewerReady(page);
  await page.keyboard.press("p");
  await expect(prompt).toHaveValue(made);
  const recent = page.getByRole("dialog", { name: "Recent", exact: true });
  const earlier = recent.getByRole("list", { name: "Earlier Drafts", exact: true });
  await page.getByRole("button", { name: "Recent", exact: true }).click();
  await earlier.getByText(typed, { exact: true }).click();
  await expect(prompt).toHaveValue(typed);
  await page.getByRole("button", { name: "Recent", exact: true }).click();
  await expect(earlier.getByText(made, { exact: true })).toBeVisible();
  await expect(earlier.getByText(typed, { exact: true })).toBeHidden();
});
