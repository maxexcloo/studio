import type { Page, Response } from "@playwright/test";

import { expect, isPhone, test, unique } from "./fixtures";

// Settings › Administration on the spec Studio. It runs single-user, so Groups and Users show only
// once its deployment reads multi-user; their records are the spec's own, made through the page.

const section = (page: Page, name: string) =>
  page.getByRole("region", { name: `Settings: ${name}`, exact: true });

async function multiUser(page: Page) {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), singleUser: false } });
  });
}

/** Clicks a switch's track, which covers its unlabelled input. */
const flip = (page: Page, name: string) =>
  page
    .locator("label")
    .filter({ has: page.getByRole("switch", { name, exact: true }) })
    .click();

/** Chooses a row's action from its ⋯ menu. */
async function act(page: Page, name: string, action: string) {
  await page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

test("Groups creates, edits and deletes an access group @shared", async ({ page }) => {
  await multiUser(page);
  await page.goto("/settings#groups");
  const groups = section(page, "Groups");
  const name = unique("Night Shift");
  await groups.getByRole("button", { name: "New Group", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New Group", exact: true });
  await editor.getByRole("textbox", { name: "Name" }).fill(name);
  await editor.getByRole("checkbox", { name: "LoRAs" }).check();
  await editor.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editor).toBeHidden();
  // New groups start with People, Dream and Prompt Assistant.
  const row = groups.getByRole("row", { name, exact: true });
  await expect(row).toContainText("0 local models · 0 users");
  for (const permission of ["Dream", "LoRAs", "People", "Prompt Assistant"])
    await expect(row.getByText(permission, { exact: true })).toBeVisible();

  await row.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Group", exact: true });
  await edit.getByRole("checkbox", { name: "All Local Models" }).check();
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(row).toContainText("All local models · 0 users");

  await act(page, name, "Delete");
  const confirm = page.getByRole("dialog", { name: "Delete Group", exact: true });
  await expect(confirm).toContainText(`Delete ${name}?`);
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
});

test("Users creates, renames, disables and deletes an account @shared", async ({ page }) => {
  await multiUser(page);
  await page.goto("/settings#users");
  const users = section(page, "Users");
  const name = unique("Robin");
  const subject = unique("robin").replace(" ", "-");
  await users.getByRole("button", { name: "New User", exact: true }).click();
  const create = page.getByRole("dialog", { name: "New User", exact: true });
  await create.getByRole("textbox", { name: "Name" }).fill(name);
  await create.getByRole("textbox", { name: "Sign-In Identity" }).fill(subject);
  await create.getByRole("button", { name: "Create", exact: true }).click();
  await expect(create).toBeHidden();
  const row = (named: string) => users.getByRole("row", { name: named, exact: true });
  await expect(row(name)).toContainText(subject);
  await expect(row(name).getByRole("combobox", { name: `Access Group for ${name}` })).toBeEnabled();

  const renamed = unique("Robin Hood");
  await act(page, name, "Rename…");
  const rename = page.getByRole("dialog", { name: "Rename User", exact: true });
  await rename.getByRole("textbox", { name: "Name", exact: true }).fill(renamed);
  await rename.getByRole("button", { name: "Save", exact: true }).click();
  await expect(row(renamed)).toBeVisible();

  await act(page, renamed, "Disable");
  const disable = page.getByRole("dialog", { name: "Disable User", exact: true });
  await disable.getByRole("button", { name: "Disable", exact: true }).click();
  await expect(row(renamed).getByText("Disabled", { exact: true })).toBeVisible();

  await act(page, renamed, "Delete");
  const remove = page.getByRole("dialog", { name: "Delete User", exact: true });
  await remove.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row(renamed)).toHaveCount(0);
});

test("Studio switches follow at once and settle back after a failed save @shared", async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/admin/usage-events", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await held;
    return route.fulfill({ status: 500, json: { error: "The setting could not be saved" } });
  });
  await page.goto("/settings#studio");
  const studio = section(page, "Studio");
  const collect = studio.getByRole("switch", { name: "Collect Usage Statistics", exact: true });
  await expect(collect).toBeEnabled();
  const before = await collect.isChecked();
  await flip(page, "Collect Usage Statistics");
  // The switch moves before Studio answers.
  await expect(collect).toBeChecked({ checked: !before });
  release();
  await expect(page.getByText("The setting could not be saved")).toBeVisible();
  await expect(collect).toBeChecked({ checked: before });

  // The seeded failed job makes Delete Failed Items available; Cancel leaves it be.
  const danger = studio.getByRole("region", { name: "Danger Zone", exact: true });
  await danger.getByRole("button", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete Failed Items", exact: true });
  await expect(confirm).toContainText("Remove all failed and cancelled items from the gallery?");
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirm).toBeHidden();
});

test("Dream Policy saves a number on Enter and a switch at once @shared", async ({ page }) => {
  await page.goto("/settings#dream-policy");
  const policy = section(page, "Dream Policy");
  const delay = policy.getByRole("textbox", { name: "Video Idle Delay", exact: true });
  const ceiling = policy.getByRole("switch", { name: "Enforce Daily Ceilings", exact: true });
  await expect(delay).not.toHaveValue("");
  const [minutes, enforced] = [await delay.inputValue(), await ceiling.isChecked()];
  const next = String((Number(minutes) + 1) % 120);
  // Two quick changes queue, so neither waits for the other and both save.
  const change = async (value: string) => {
    const answers: number[] = [];
    const listen = (response: Response) => {
      if (
        response.url().endsWith("/api/plugins/dream/policy") &&
        response.request().method() === "PUT"
      )
        answers.push(response.status());
    };
    page.on("response", listen);
    await delay.fill(value);
    await delay.press("Enter");
    await flip(page, "Enforce Daily Ceilings");
    await expect.poll(() => answers).toEqual([200, 200]);
    page.off("response", listen);
  };
  await change(next);
  await page.reload();
  await expect(delay).toHaveValue(next);
  await expect(ceiling).toBeChecked({ checked: !enforced });
  // Other specs share this Studio's policy, so it goes back as it was.
  await change(minutes);
  await page.reload();
  await expect(delay).toHaveValue(minutes);
  await expect(ceiling).toBeChecked({ checked: enforced });
});

test("Where Work Runs keeps the owner order and saves each choice for everyone @shared", async ({
  page,
}) => {
  // Studio's work defaults are shared, so the save is answered here and changes nothing.
  const saved: unknown[] = [];
  await page.route("**/api/admin/work", (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    saved.push(body);
    return route.fulfill({ json: body });
  });
  await page.goto("/settings#where-work-runs");
  const where = section(page, "Where Work Runs");
  await expect(where.getByRole("region")).toHaveText([/^Images/, /^Videos/, /^Dream/, /^Text/]);
  const length = where.getByRole("combobox", { name: "Starting Clip Length", exact: true });
  await length.click();
  await page.getByRole("option", { name: "8 seconds", exact: true }).click();
  await expect(length).toHaveValue("8 seconds");
  await expect.poll(() => saved).toEqual([expect.objectContaining({ videoSeconds: 8 })]);
});

test("Workers lists Radiance's models by state and refreshes them", async ({ page }) => {
  await page.goto("/settings#workers");
  const workers = section(page, "Workers");
  const models = workers.getByRole("table", { name: "Models", exact: true });
  await expect(models.getByRole("row", { name: "Fixture Image", exact: true })).toContainText(
    "Ready",
  );
  await expect(models.getByRole("row", { name: "Fixture Cold", exact: true })).toContainText(
    "Loads on Use",
  );
  const read = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/models");
  await workers.getByRole("button", { name: "Refresh", exact: true }).click();
  await read;
});

test("Usage Statistics counts each model's results, named on phones", async ({ page }) => {
  await page.goto("/settings#usage-statistics");
  const usage = section(page, "Usage Statistics");
  const row = usage
    .getByRole("table", { name: "Generation Usage", exact: true })
    .getByRole("row", { name: "Fixture Image", exact: true });
  // Phones fold the counts under the model, each with its noun.
  if (isPhone(page)) await expect(row).toContainText(/Images · \d+ Results · \d+ Failed · .+ GPU/);
  else
    await expect(usage.getByRole("columnheader")).toHaveText([
      /Model/,
      /Results/,
      /Failed/,
      /GPU Time/,
    ]);
  await expect(usage.getByRole("region", { name: "Danger Zone", exact: true })).toBeVisible();
});

test("Usage Statistics names upscales and cloud runs as their kind", async ({ page }) => {
  const day = new Date().toISOString().slice(0, 10);
  const counts = { completed: 1, failed: 0, milliseconds: 1000, outputs: 1 };
  await page.route("**/api/usage-statistics?*", (route) =>
    route.fulfill({
      json: [
        { ...counts, day, kind: "upscale", model: "fixture-upscale" },
        { ...counts, day, kind: "cloud.video", model: "cloud/fixture" },
      ],
    }),
  );
  await page.goto("/settings#usage-statistics");
  const table = section(page, "Usage Statistics").getByRole("table", {
    name: "Generation Usage",
    exact: true,
  });
  await expect(table).toContainText("Upscales");
  await expect(table).toContainText("Videos");
  await expect(table).not.toContainText("cloud.video");
});
