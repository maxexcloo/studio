import { expect, open, test, unique } from "./fixtures";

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
