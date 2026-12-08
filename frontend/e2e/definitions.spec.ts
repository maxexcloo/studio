import { type Page } from "@playwright/test";

import { expect, isPhone, test, unique } from "./fixtures";

async function searchGuides(page: Page, query: string) {
  if (isPhone(page)) await page.getByRole("button", { name: "Search Guides", exact: true }).click();
  await page.getByRole("textbox", { name: "Search Guides", exact: true }).fill(query);
}

async function guideAction(page: Page, name: string, action: string) {
  await page
    .getByRole("row", { name, exact: true })
    .getByRole("button", { name: `Actions for ${name}`, exact: true })
    .click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

test("A guide saves new versions and restores an earlier one as the next", async ({ page }) => {
  const name = unique("Coastal guide");
  await page.goto("/library#guides");
  await page.getByRole("button", { name: "New Guide", exact: true }).click();
  const created = page.getByRole("dialog", { name: "New Guide", exact: true });
  await created.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await created
    .getByRole("textbox", { name: "Instruction", exact: true })
    .fill("Favour sea light.");
  await created.getByRole("button", { name: "Create", exact: true }).click();
  await expect(created).toBeHidden();

  await searchGuides(page, name);
  await page.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
  const editor = page.getByRole("dialog", { name: /^Edit Guide/ });
  const instruction = editor.getByRole("textbox", { name: "Instruction", exact: true });
  await expect(instruction).toHaveValue("Favour sea light.");
  await instruction.fill("Favour storm light.");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeHidden();

  // The row shows when it was last saved; the versions name who saved each.
  // In the browser's time zone, which can differ from the runner's.
  const today = await page.evaluate(() =>
    new Intl.DateTimeFormat("en-AU", { dateStyle: "medium" }).format(new Date()),
  );
  await expect(page.getByRole("row", { name, exact: true })).toContainText(today);
  await guideAction(page, name, "Versions…");
  const versions = page.getByRole("dialog", { name: `${name} Versions` });
  const second = versions.getByRole("row", { name: "Version 2", exact: true });
  await expect(second).toContainText("Current");
  await expect(second).toContainText("Studio");
  await versions
    .getByRole("row", { name: "Version 1", exact: true })
    .getByRole("button", { name: "Actions for Version 1", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Restore…", exact: true }).click();
  const restored = page.getByRole("dialog", { name: /^Edit Guide/ });
  await expect(
    restored.getByText("Opened on v1. Save to make it the current version."),
  ).toBeVisible();
  await expect(restored.getByRole("textbox", { name: "Instruction", exact: true })).toHaveValue(
    "Favour sea light.",
  );
  await restored.getByRole("button", { name: "Save", exact: true }).click();
  await expect(restored).toBeHidden();

  await guideAction(page, name, "Versions…");
  await expect(
    page
      .getByRole("dialog", { name: `${name} Versions` })
      .getByRole("row", { name: "Version 3", exact: true }),
  ).toContainText("Current");
});

test("Deleting a guide asks first and removes its row", async ({ page }) => {
  const name = unique("Passing guide");
  await page.goto("/library#guides");
  await page.getByRole("button", { name: "New Guide", exact: true }).click();
  const created = page.getByRole("dialog", { name: "New Guide", exact: true });
  await created.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await created.getByRole("textbox", { name: "Instruction", exact: true }).fill("Keep it brief.");
  await created.getByRole("button", { name: "Create", exact: true }).click();
  await searchGuides(page, name);
  await guideAction(page, name, "Delete");
  const confirm = page.getByRole("dialog", { name: "Delete Guide", exact: true });
  await expect(confirm).toContainText(`Delete ${name}?`);
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("row", { name, exact: true })).toHaveCount(0);
});

test("A template is created, listed under its menus and deleted in Library › Templates", async ({
  page,
}) => {
  const name = unique("Lantern template");
  await page.goto("/library#templates");
  await page.getByRole("button", { name: "New Template", exact: true }).click();
  const created = page.getByRole("dialog", { name: "New Template", exact: true });
  await created.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await created
    .getByRole("radiogroup", { name: "Template Type" })
    .getByText("Animate", { exact: true })
    .click();
  await created.getByRole("textbox", { name: "Instruction", exact: true }).fill("Sway gently.");
  await created.getByRole("button", { name: "Create", exact: true }).click();
  await expect(created).toBeHidden();

  if (isPhone(page))
    await page.getByRole("button", { name: "Search Templates", exact: true }).click();
  await page.getByRole("textbox", { name: "Search Templates", exact: true }).fill(name);
  const row = page.getByRole("row", { name, exact: true });
  await expect(row).toContainText("Animate");
  await row.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete Template", exact: true });
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
});
