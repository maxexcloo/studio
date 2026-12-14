import type { Page } from "@playwright/test";

import { expect, open, test, unique } from "./fixtures";

/** Settings' sections by their address, with the title each shows as its heading. */
const SECTIONS = [
  ["account", "Account"],
  ["sessions", "Sessions"],
  ["appearance", "Appearance"],
  ["notifications", "Notifications"],
  ["configuration", "Configuration"],
  ["defaults", "Defaults"],
  ["dream-policy", "Dream Policy"],
  ["model-policy", "Model Policy"],
  ["workers", "Workers"],
  ["unfinished", "Unfinished Items"],
  ["usage", "Usage"],
  ["reddit", "Reddit"],
  ["civitai", "Civitai"],
  ["upkeep", "Gallery Upkeep"],
  ["danger", "Danger Zone"],
  ["shortcuts", "Keyboard Shortcuts"],
  ["about", "About"],
] as const;

const title = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true, level: 2 });

test("Every settings section opens at its own address, administrators included @shared", async ({
  page,
}) => {
  for (const [id, name] of SECTIONS) {
    await open(page, `/settings/${id}`);
    await expect(title(page, name), `${id} shows its heading`).toBeVisible();
  }
});

test("Settings groups You then Studio and switches between sections @shared", async ({ page }) => {
  await open(page, "/settings/account");
  const nav = page.getByRole("navigation", {
    name: "Settings Sections",
    exact: true,
  });
  await expect(nav.getByRole("heading", { level: 3 })).toHaveText(["You", "Studio"]);
  await nav.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(title(page, "Appearance")).toBeVisible();
  await nav.getByRole("button", { name: "Workers", exact: true }).click();
  await expect(title(page, "Workers")).toBeVisible();
});

test("Appearance saves the theme to the account at once", async ({ page }) => {
  await open(page, "/settings/appearance");
  await page.getByRole("radio", { name: "Light", exact: true }).click({ force: true });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  // A device without the paint hint, such as a new one, still gets the account's theme.
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("studio:theme")))
    .toContain("light");
  await page.evaluate(() => localStorage.removeItem("studio:theme"));
  await page.reload();
  await expect(page.getByRole("radio", { name: "Light", exact: true })).toBeChecked();
  // The account keeps its theme for the other specs.
  await page.getByRole("radio", { name: "Dark", exact: true }).click({ force: true });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("Dream Policy forces Dream on for every account and back to each account's choice", async ({
  page,
}) => {
  await open(page, "/settings/dream-policy");
  await page.getByRole("radio", { name: "On", exact: true }).click({ force: true });
  await page.reload();
  await expect(page.getByRole("radio", { name: "On", exact: true })).toBeChecked();
  // The seed's Dream stays per account for the other specs.
  await page.getByRole("radio", { name: "Per Account", exact: true }).click({ force: true });
  await expect(page.getByRole("radio", { name: "Per Account", exact: true })).toBeChecked();
});

test("Groups creates, edits and deletes an access group @shared", async ({ page }) => {
  const name = unique("Friends");
  // Groups are for several accounts, which single-user mode hides; the group routes still answer.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), singleUser: false } });
  });
  await open(page, "/settings/groups");
  await page.getByRole("button", { name: "New Group", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Group", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create Group", exact: true }).click();
  await expect(dialog).toBeHidden();
  const more = page.getByRole("button", {
    name: `More for ${name}`,
    exact: true,
  });
  await expect(more).toBeVisible();
  await more.click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Group", exact: true });
  await edit.getByRole("switch", { name: "Prompt Assistant", exact: true }).click({ force: true });
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(page.getByText("5 features")).toBeVisible();
  await more.click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete Group", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(more).toHaveCount(0);
});

// Parity gap: Create User leaves its dialog open and adds no row.
test.fixme("Users creates an account and deletes it @shared", async ({ page }) => {
  const name = unique("Robin");
  await open(page, "/settings/users");
  await page.getByRole("button", { name: "New User…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New User", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create User", exact: true }).click();
  await expect(dialog).toBeHidden();
  const more = page.getByRole("button", {
    name: `More for ${name}`,
    exact: true,
  });
  await expect(more).toBeVisible();
  await more.click();
  await page.getByRole("menuitem", { name: /^Delete/ }).click();
  await page
    .getByRole("dialog", { name: /^Delete/ })
    .getByRole("button", { name: /^Delete/ })
    .click();
  await expect(more).toHaveCount(0);
});

test.describe(() => {
  test.use({ serviceWorkers: "block" });

  // Parity gap: the Collect switch stays on after a failed save.
  test.fixme("Usage's Collect switch follows at once and settles back after a failed save @shared", async ({
    page,
  }) => {
    await page.route("**/api/settings/usage", (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({
            status: 500,
            json: { title: "The setting could not be saved" },
          })
        : route.fallback(),
    );
    await open(page, "/settings/usage");
    const collect = page.getByRole("switch", { name: "Collect", exact: true });
    await expect(collect).not.toBeChecked();
    await collect.click({ force: true });
    await expect(page.getByText("The setting could not be saved")).toBeVisible();
    await expect(collect).not.toBeChecked();
  });
});

test("Workers shows its services, queue hold and a way to Radiance's models @shared", async ({
  page,
}) => {
  await open(page, "/settings/workers");
  await expect(page.getByRole("switch", { name: "Hold Queue", exact: true })).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toBeVisible();
  // Pausing a service would hold every other spec's work, so this only finds the control.
  await expect(page.getByRole("button", { name: "Pause Images", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Library › Models", exact: true })).toBeVisible();
});

test("Notifications offers its events", async ({ page }) => {
  await open(page, "/settings/notifications");
  await expect(page.getByRole("heading", { name: "Events", level: 3 })).toBeVisible();
});
