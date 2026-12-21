import { expect, open, test, unique } from "./fixtures";

test("Taste adds, edits and removes a note @shared", async ({ page }) => {
  await open(page, "/library/taste");
  const text = unique("Soft window light on denim");
  await page.getByRole("button", { name: "New Note", exact: true }).click();
  const add = page.getByRole("dialog", { name: "New Note", exact: true });
  await add.getByRole("textbox", { name: "Note", exact: true }).fill(text);
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(text, { exact: true })).toBeVisible();

  const edited = `${text}, quiet laundromat`;
  await page.getByRole("button", { name: `Edit ${text}`, exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Note", exact: true });
  await edit.getByRole("textbox", { name: "Note", exact: true }).fill(edited);
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(edited, { exact: true })).toBeVisible();

  await page.getByRole("button", { name: `Remove ${edited}`, exact: true }).click();
  await expect(page.getByText(edited, { exact: true })).toBeHidden();
});
