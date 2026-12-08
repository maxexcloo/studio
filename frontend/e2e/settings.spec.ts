import type { Page } from "@playwright/test";

import { expect, isPhone, test, unique, upload } from "./fixtures";

// Settings › Studio on the spec Studio. It runs single-user, so Groups and Users show only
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

test("Usage's Collect switch follows at once and settles back after a failed save @shared", async ({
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
  await page.goto("/settings#usage");
  const usage = section(page, "Usage");
  const collect = usage.getByRole("switch", { name: "Collect Usage Statistics", exact: true });
  await expect(collect).toBeEnabled();
  const before = await collect.isChecked();
  await flip(page, "Collect Usage Statistics");
  // The switch moves before Studio answers.
  await expect(collect).toBeChecked({ checked: !before });
  release();
  await expect(page.getByText("The setting could not be saved")).toBeVisible();
  await expect(collect).toBeChecked({ checked: before });
});

test("Workers offers Delete Failed Items in its Danger Zone @shared", async ({ page }) => {
  await page.goto("/settings#workers");
  // The seeded failed job makes Delete Failed Items available; Cancel leaves it be.
  const danger = section(page, "Workers").getByRole("region", { name: "Danger Zone", exact: true });
  await danger.getByRole("button", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete Failed Items", exact: true });
  await expect(confirm).toContainText("Remove all failed and cancelled items from the gallery?");
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirm).toBeHidden();
});

test("Configuration offers each setting's choices, disables what studio.yaml sets and saves the rest @shared", async ({
  page,
}) => {
  await page.goto("/settings#configuration");
  const configuration = section(page, "Configuration");
  // The spec Studio's file sets Dream's daily images and models, so their controls show them, disabled.
  const dream = configuration.getByRole("region", { name: "Dream", exact: true });
  await expect(dream).toContainText("Set in studio.yaml.");
  await expect(
    dream.getByRole("textbox", { name: "Image Daily Limit", exact: true }),
  ).toBeDisabled();
  await expect(dream.getByRole("textbox", { name: "Image Daily Limit", exact: true })).toHaveValue(
    "4",
  );

  // The file leaves the vision model to the app, which offers Radiance's vision models by name.
  const models = configuration.getByRole("region", { name: "Models", exact: true });
  const vision = models.getByRole("combobox", { name: "Vision", exact: true });
  await expect(models.getByRole("combobox", { name: "Embedding", exact: true })).toBeDisabled();
  await vision.click();
  await expect(page.getByRole("option", { name: "Fixture Image", exact: true })).toHaveCount(0);
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/admin/settings/models.vision") &&
      response.request().method() === "PUT",
  );
  await page.getByRole("option", { name: "Fixture Chat", exact: true }).click();
  // The row shows the choice at once; the reload waits for Studio to keep it.
  expect((await saved).status()).toBe(200);
  await expect(vision).toHaveValue("Fixture Chat");
  await expect(models).toContainText("Applies once Studio restarts.");
  await expect(configuration.getByRole("button", { name: "Restart", exact: true })).toBeVisible();
  await page.reload();
  await expect(vision).toHaveValue("Fixture Chat");

  // Other specs share this Studio, so the setting goes back to unset, which Studio runs with.
  // Mantine hides its clear button from the accessibility tree, as the field itself clears.
  await models.locator('button[aria-label="Clear Vision"]').click();
  await expect(vision).toHaveValue("");
  await expect(configuration.getByRole("button", { name: "Restart", exact: true })).toHaveCount(0);
});

test("Dream Policy saves a number on Enter and a switch at once @shared", async ({ page }) => {
  // Studio's policy is shared, so the saves are answered here and change nothing.
  const saved: { version: number }[] = [];
  await page.route("**/api/plugins/dream/policy", (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const body = route.request().postDataJSON() as { version: number };
    saved.push(body);
    return route.fulfill({ json: { ...body, version: body.version + 1 } });
  });
  await page.goto("/settings#dream-policy");
  const policy = section(page, "Dream Policy");
  const delay = policy.getByRole("textbox", { name: "Video Idle Delay", exact: true });
  const ceiling = policy.getByRole("switch", { name: "Enforce Daily Ceilings", exact: true });
  await expect(delay).not.toHaveValue("");
  const enforced = await ceiling.isChecked();
  const next = (Number(await delay.inputValue()) + 1) % 120;
  await delay.fill(String(next));
  await delay.press("Enter");
  await flip(page, "Enforce Daily Ceilings");
  // Two quick changes queue, each over the version the save before it returned.
  await expect.poll(() => saved.length).toBe(2);
  expect(saved[1]).toMatchObject({
    hardCeiling: !enforced,
    version: saved[0]!.version + 1,
    videoIdleMinutes: next,
  });
  await expect(delay).toHaveValue(String(next));
  await expect(ceiling).toBeChecked({ checked: !enforced });
});

test("Defaults keeps the owner order and saves each choice for everyone @shared", async ({
  page,
}) => {
  // Studio's work defaults are shared, so the save is answered here and changes nothing.
  const saved: unknown[] = [];
  await page.route("**/api/admin/work", (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    saved.push(body);
    return route.fulfill({ json: body });
  });
  await page.goto("/settings#defaults");
  const where = section(page, "Defaults");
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
  await workers
    .getByRole("region", { name: "Models", exact: true })
    .getByRole("button", { name: /^Show More/ })
    .click();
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

test("Unfinished Items retries and clears failed work for any account @shared", async ({
  page,
  request,
}) => {
  // Radiance refuses an unknown model, so the job fails without making media.
  const prompt = unique("Unfinished failure");
  await request.post("/api/jobs", {
    data: { kind: "image", model: "missing", request: { prompt } },
  });
  await page.goto("/settings#workers");
  await section(page, "Workers").getByRole("button", { name: "Manage", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Unfinished Items", exact: true });
  const row = dialog.getByRole("row", { name: prompt, exact: true });
  await expect(row).toContainText("Failed");
  const retried = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/admin/jobs" && response.ok(),
  );
  await act(page, prompt, "Retry");
  await retried;
  await expect(row).toContainText("Failed");
  await act(page, prompt, "Clear");
  await expect(row).toHaveCount(0);
});

test("Usage counts each model's results, named on phones", async ({ page }) => {
  await page.goto("/settings#usage");
  const usage = section(page, "Usage");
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

test("Usage names upscales as their kind", async ({ page, request }) => {
  const media = await upload(request, `${unique("Gum")}.png`, [90, 120, 60], [1024, 768]);
  await request.post("/api/jobs", {
    data: { kind: "upscale", model: "fixture-seedvr2", parentId: media, request: { target: 2048 } },
  });
  await page.goto("/settings#usage");
  const table = section(page, "Usage").getByRole("table", {
    name: "Generation Usage",
    exact: true,
  });
  await expect(table).toContainText("Upscales");
});
