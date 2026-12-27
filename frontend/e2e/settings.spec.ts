import type { Page } from "@playwright/test";

import { expect, isPhone, open, ownAppearance, test, unique } from "./fixtures";
import { pluginsOff } from "./helpers";

/** Settings' and Administration's sections by their address, with the title each shows as its heading. */
const SECTIONS = [
  ["settings/account", "Account"],
  ["settings/appearance", "Appearance"],
  ["settings/chat", "Chat"],
  ["settings/connections", "Connections"],
  ["settings/dream", "Dream"],
  ["settings/models", "Models"],
  ["settings/notifications", "Notifications"],
  ["settings/prompt-rules", "Prompt Rules"],
  ["administration/connections", "Connections"],
  ["administration/plugins", "Plugins"],
  ["administration/quality", "Quality"],
  ["administration/assistant", "Assistant"],
  ["administration/generation", "Generation"],
  ["administration/workers", "Workers"],
  ["administration/usage", "Usage"],
  ["administration/radiance", "Radiance"],
  ["administration/performance", "Performance"],
  ["administration/upkeep", "Upkeep"],
  ["settings/shortcuts", "Keyboard Shortcuts"],
  ["administration/about", "About"],
] as const;

const title = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true, level: 2 });

test("Every settings section opens at its own address, administrators included @shared", async ({
  page,
}) => {
  for (const [id, name] of SECTIONS) {
    await open(page, `/${id}`);
    await expect(title(page, name), `${id} shows its heading`).toBeVisible();
  }
});

test("Dream's menu opens its settings in Settings, and closing them returns to Dream @shared", async ({
  page,
}) => {
  await open(page, "/dream");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/dream$/);
  await expect(title(page, "Dream")).toBeVisible();
  for (const name of ["Dream", "Make: Images", "Make: Videos", "Never Pause"])
    await expect(page.getByRole("switch", { name, exact: true })).toBeVisible();
  for (const name of ["Extend Videos To", "Upscale", "Exploration"])
    await expect(page.getByRole("radiogroup", { name, exact: true })).toBeVisible();
  for (const name of ["Images", "Videos", "Comparisons", "From Your Gallery", "New Ideas"])
    await expect(page.getByRole("slider", { name, exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Dream Settings" })).toHaveCount(0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).toHaveURL(/\/dream$/);
});

test("A link to Defaults, which Models took in, opens Models @shared", async ({ page }) => {
  await open(page, "/settings/defaults");
  await expect(page).toHaveURL(/\/settings\/models$/);
  await expect(page.getByText("Image Count", { exact: true }).first()).toBeVisible();
});

test("Settings lists an account's own sections under no heading, and the account menu opens Administration", async ({
  page,
}) => {
  test.skip(isPhone(page), "A phone's title picks the section");
  await open(page, "/settings/account");
  const nav = page.getByRole("navigation", {
    name: "Settings Sections",
    exact: true,
  });
  await expect(nav.getByRole("heading", { level: 3 })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Workers", exact: true })).toHaveCount(0);
  await nav.getByRole("link", { name: "Appearance", exact: true }).click();
  await expect(title(page, "Appearance")).toBeVisible();
  await nav.getByRole("link", { name: "Models", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/models$/);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Administration", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Administration Sections", exact: true })
    .getByRole("link", { name: "Workers", exact: true })
    .click();
  await expect(title(page, "Workers")).toBeVisible();
});

test("On a phone, Administration's title picks its section, in its groups", async ({ page }) => {
  test.skip(!isPhone(page), "Desktop lists the sections beside them");
  await open(page, "/administration/plugins");
  const picker = page.getByRole("dialog").getByRole("button", { name: "Plugins", exact: true });
  await picker.click();
  const sections = page.getByRole("menuitemradio");
  await sections.filter({ hasText: /^Generation$/ }).click();
  await expect(page).toHaveURL(/\/administration\/generation$/);
  await expect(page.getByRole("menu")).toBeHidden();
  await page.getByRole("dialog").getByRole("button", { name: "Generation", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Workers", exact: true }).click();
  await expect(page).toHaveURL(/\/administration\/workers$/);
});

test("On a phone, Settings' title picks its section", async ({ page }) => {
  test.skip(!isPhone(page), "Desktop lists the sections beside them");
  await open(page, "/settings/account");
  await page.getByRole("dialog").getByRole("button", { name: "Account", exact: true }).click();
  await expect(page.getByRole("menuitemradio").first()).toHaveText("Account");
  await page.getByRole("menuitemradio", { name: "Appearance", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await expect(page.getByRole("radio", { name: "Dark", exact: true })).toBeAttached();
});

test("Appearance saves the theme to the account at once", async ({ page }) => {
  await ownAppearance(page);
  await open(page, "/settings/appearance");
  await page.getByRole("radio", { name: "Light", exact: true }).click({ force: true });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  // A device without the paint hint, such as a new one, still gets the account's theme.
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem(`studio:${localStorage.getItem("studio:account")}:theme`),
      ),
    )
    .toContain("light");
  await page.evaluate(() =>
    localStorage.removeItem(`studio:${localStorage.getItem("studio:account")}:theme`),
  );
  await page.reload();
  await expect(page.getByRole("radio", { name: "Light", exact: true })).toBeChecked();
  await page.getByRole("radio", { name: "Dark", exact: true }).click({ force: true });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // Black is the dark scheme on a black page.
  await page.getByRole("radio", { name: "Black", exact: true }).click({ force: true });
  await expect(page.locator("html")).toHaveAttribute("data-black");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("radio", { name: "Dark", exact: true }).click({ force: true });
  await expect(page.locator("html")).not.toHaveAttribute("data-black");
});

test("Density, Size and Animations change the app at once and follow the account", async ({
  page,
}) => {
  await ownAppearance(page);
  const pick = (group: string, name: string) =>
    page
      .getByRole("radiogroup", { name: group, exact: true })
      .getByRole("radio", { name, exact: true })
      .click({ force: true });
  const look = () =>
    page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const probe = document.createElement("div");
      probe.style.cssText =
        "width:var(--spacing);height:var(--spacing-11);font-size:var(--text-base)";
      document.body.append(probe);
      const at = getComputedStyle(probe);
      const out = {
        field: parseFloat(at.fontSize),
        root: parseFloat(root.fontSize),
        spacing: parseFloat(at.width),
        target: parseFloat(at.height),
      };
      probe.remove();
      return out;
    });
  await open(page, "/settings/appearance");
  await pick("Size", "Standard");
  await pick("Density", "Roomy");
  await expect.poll(async () => (await look()).spacing).toBeCloseTo(4.4, 1);
  await pick("Density", "Compact");
  await expect.poll(async () => (await look()).spacing).toBeCloseTo(3.6, 1);
  await pick("Size", "Large");
  await expect.poll(async () => (await look()).root).toBe(18);
  await pick("Size", "Small");
  await expect.poll(async () => (await look()).root).toBe(15);
  // iOS zooms into a field under 16px, and a finger needs 44px, however small the rest.
  expect((await look()).field).toBeGreaterThanOrEqual(16);
  if (isPhone(page)) expect((await look()).target).toBeGreaterThanOrEqual(44);
  await pick("Size", "Large");
  await pick("Animations", "Off");
  await expect(page.locator("html")).toHaveAttribute("data-motion", "off");
  await page.evaluate(() =>
    localStorage.removeItem(`studio:${localStorage.getItem("studio:account")}:theme`),
  );
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-size", "large");
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
});

test("A portrait tablet's setting holds its hint on one line over its select at every Size", async ({
  page,
}) => {
  test.skip(isPhone(page));
  await page.setViewportSize({ width: 820, height: 1180 });
  for (const size of ["small", "standard", "large"]) {
    await ownAppearance(page, { size });
    await open(page, "/settings/models");
    await expect(page.locator("html")).toHaveAttribute("data-size", size);
    const hint = page.getByText("Images a run makes unless the composer sets a count.");
    const box = (await hint.boundingBox())!;
    const line = await hint.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    expect(box.height).toBeLessThan(line * 1.5);
    const select = (await hint.locator("xpath=../..").locator("[data-slot=select]").boundingBox())!;
    expect(select.y).toBeGreaterThanOrEqual(box.y + box.height);
    await page.screenshot({ path: test.info().outputPath(`settings-models-${size}.png`) });
  }
});

test("A theme changed on another device shows here at once @shared", async ({ page }) => {
  await ownAppearance(page, { size: "standard" });
  const change = Promise.withResolvers<void>();
  await page.route(/\/api\/events/, async (route) => {
    await change.promise;
    await route.fulfill({
      contentType: "text/event-stream",
      body: `event: preferences.changed\ndata: {"appearance":{"size":"large"}}\n\n`,
    });
  });
  await open(page, "/settings/appearance");
  await expect(page.getByRole("radio", { name: "Standard", exact: true }).first()).toBeAttached();
  change.resolve();
  await expect(page.locator("html")).toHaveAttribute("data-size", "large");
});

test("Administration › Dream holds Dream's policy, which applies once Studio restarts, and Plugins links to it @shared", async ({
  page,
}) => {
  const save = () =>
    page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        new URL(r.url()).pathname.startsWith("/api/admin/settings/") &&
        r.ok(),
    );
  await open(page, "/administration/dream");
  const limit = page.getByRole("spinbutton", { name: "Unseen Limit", exact: true });
  const before = await limit.inputValue();
  await limit.fill("999");
  let saved = save();
  await limit.press("Enter");
  await saved;
  await page.reload();
  await expect(limit).toHaveValue("999");
  await expect(page.getByText("Applies once Studio restarts.").first()).toBeVisible();
  // The seed keeps its limit for the other specs.
  await limit.fill(before);
  saved = save();
  await limit.press("Enter");
  await saved;
  // Settings with a page of their own show there, and Plugins keeps only the switches, each linking to its page.
  await expect(page.getByText("Window", { exact: true })).toHaveCount(0);
  await open(page, "/administration/plugins");
  await expect(page.getByRole("switch", { name: "Dream", exact: true })).toBeVisible();
  await expect(page.getByRole("spinbutton", { name: "Unseen Limit", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Dream Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/administration\/dream$/);
});

test("A plugin that is off shows what it can't start without, and its switch waits for it @shared", async ({
  page,
}) => {
  await pluginsOff(page, { reddit: {} });
  await open(page, "/administration/plugins");
  const reddit = page.getByRole("switch", { name: "Reddit", exact: true });
  await expect(reddit).toBeDisabled();
  await expect(page.getByText("Set Redlib URL first.")).toBeVisible();
  await expect(page.getByText("Redlib URL", { exact: true })).toBeVisible();
  // Its other settings wait until it runs.
  await expect(page.getByText("Blocked Subreddits", { exact: true })).toHaveCount(0);
  await pluginsOff(page, { reddit: { "redlib-url": "https://redlib.example.org" } });
  await page.reload();
  await expect(reddit).toBeEnabled();
  await expect(page.getByText("Set Redlib URL first.")).toHaveCount(0);
});

test("Connections names each outside service, tests one or all and holds their addresses @shared", async ({
  page,
}) => {
  const asked: (string | null)[] = [];
  await page.route("**/api/admin/connections/health**", async (route) => {
    const id = new URL(route.request().url()).searchParams.get("id");
    asked.push(id);
    const list = (await (await page.request.get("/api/admin/connections")).json()).data;
    await route.fulfill({
      json: {
        data: list
          .filter((c: { id: string }) => !id || c.id === id)
          .map((c: { id: string; plugin?: string }) =>
            c.plugin === "reddit"
              ? { id: c.id, healthy: false, detail: "upstream returned HTTP 503" }
              : { id: c.id, healthy: true },
          ),
      },
    });
  });
  await open(page, "/administration/connections");
  const local = page.getByRole("button", { name: /^Test Radiance Local Models/ });
  const tests = page.getByRole("button", { name: /^Test .+, / });
  await expect(local).toHaveAccessibleName(/Not Tested$/);
  expect(asked).toEqual([]);
  // One test asks and marks that connection alone.
  await local.click();
  await expect(local).toHaveAccessibleName(/Working$/);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toBeTruthy();
  await expect(page.getByRole("button", { name: /^Test .+, Working$/ })).toHaveCount(1);
  await page.getByRole("button", { name: "Test All", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Test Reddit .+, Failed$/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /^Test .+, Working$/ })).toHaveCount(
    (await tests.count()) - 1,
  );
  expect(asked).toHaveLength(2);
  await expect(page.getByText("upstream returned HTTP 503", { exact: true })).toHaveCount(1);
  await expect(page.getByText("Redlib URL", { exact: true })).toBeVisible();
  await expect(page.getByText("Local Models", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Radiance", exact: true })).toBeVisible();
  // Each says whether it takes a key, by the variable that holds it.
  await expect(page.getByText(/Key from \w+|No key/).first()).toBeVisible();
  // Where a service is reached shows here, not again on Plugins.
  await open(page, "/administration/plugins");
  await expect(page.getByRole("switch", { name: "Reddit", exact: true })).toBeVisible();
  await expect(page.getByText("Redlib URL", { exact: true })).toHaveCount(0);
});

test("A typed number setting saves once, when Enter is pressed @shared", async ({ page }) => {
  const saves: (string | null)[] = [];
  page.on("request", (r) => {
    if (r.method() === "PUT" && new URL(r.url()).pathname.startsWith("/api/admin/settings/"))
      saves.push(r.postData());
  });
  const saved = () =>
    page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        new URL(r.url()).pathname.startsWith("/api/admin/settings/") &&
        r.ok(),
    );
  await open(page, "/administration/dream");
  const minutes = page.getByRole("spinbutton", { name: "Idle Minutes", exact: true });
  const before = await minutes.inputValue();
  await minutes.press("ControlOrMeta+a");
  await minutes.pressSequentially("25");
  let landed = saved();
  await minutes.press("Enter");
  await landed;
  expect(saves).toEqual(['{"value":25}']);
  // The seed keeps its value for the other specs.
  await minutes.fill(before);
  landed = saved();
  await minutes.press("Enter");
  await landed;
});

test("Groups creates, edits and deletes an access group @shared", async ({ page, request }) => {
  const name = unique("Friends");
  // Accounts are for several people, which single-user mode hides; the group routes still answer.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), singleUser: false } });
  });
  await open(page, "/administration/groups");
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
  // By its label, as a forced click on the hidden input could land before the menu has gone.
  await edit.getByText("Prompt Assistant", { exact: true }).click();
  await expect(edit.getByRole("switch", { name: "Prompt Assistant" })).not.toBeChecked();
  // Its local models are ticked in the picker every list of several uses.
  await edit.getByText("All Local Models", { exact: true }).click();
  await edit.getByRole("textbox", { name: "Search Models", exact: true }).fill("Fixture Image");
  const model = edit.getByRole("button", { name: "Fixture Image", exact: true });
  await model.click();
  await expect(model).toHaveAttribute("aria-pressed", "true");
  // Another change refreshes the groups, which leaves the open form's changes be.
  const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/admin");
  const other = await request.post("/api/admin/groups", {
    data: { id: "", name: unique("Other"), allModels: true, features: {}, models: [] },
  });
  await refreshed;
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  // Its own row: a group left by an earlier attempt can show the same count.
  await expect(
    page
      .getByRole("button")
      .filter({ hasText: name })
      .filter({ hasText: "4 features" })
      .filter({ hasText: "1 model" }),
  ).toBeVisible();
  await more.click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete Group", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(more).toHaveCount(0);
  await request.delete(`/api/admin/groups/${(await other.json()).id}`);
});

test("Users creates a user and deletes it @shared", async ({ page }) => {
  const name = unique("Robin");
  // Accounts are for several people, which single-user mode hides; the account routes still answer.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), singleUser: false } });
  });
  await open(page, "/administration/users");
  await page.getByRole("button", { name: "New User", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New User", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  // Single-user mode signs accounts in by single sign-on identity, so no password shows.
  await dialog.getByRole("textbox", { name: "Sign-In Identity", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  const more = page.getByRole("button", {
    name: `More for ${name}`,
    exact: true,
  });
  await expect(more).toBeVisible();
  await more.click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: /^Delete/ })
    .getByRole("button", { name: /^Delete/ })
    .click();
  await expect(more).toHaveCount(0);
});

test("Workers shows its services, queue hold, unfinished work and a way to Radiance's models @shared", async ({
  page,
}) => {
  await open(page, "/administration/workers");
  await expect(
    page.getByRole("switch", { name: "Hold Generations", exact: true }),
  ).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Running", exact: true })).toBeVisible();
  // Pausing a service would hold every other spec's work, so this only finds the control.
  await expect(page.getByRole("button", { name: "Pause Images", exact: true })).toBeVisible();
  await expect(page.getByText(/Card 0 · [\d.]+ GiB Free/)).toBeVisible();
});

test("Performance runs a smoke test on each model chosen and lists the runs", async ({ page }) => {
  await open(page, "/administration/performance");
  await page.getByRole("button", { name: "Run Benchmark", exact: true }).click();
  await page.getByRole("button", { name: "Run Smoke Test", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Choose Models", exact: true });
  // Select All ticks every model and turns into Select None, which clears them.
  await dialog.getByRole("button", { name: "Select All", exact: true }).click();
  await dialog.getByRole("button", { name: "Select None", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
  await dialog.getByText("Fixture Image", { exact: true }).click();
  await dialog.getByText("Fixture Video", { exact: true }).click();
  await dialog.getByRole("button", { name: "Run", exact: true }).click();
  // The list rereads every 5 s while a test runs, so a result can take two reads to show.
  await expect(page.getByText(/Run\s[\d.]+\sm?s\s·\sSize/).first()).toBeVisible({
    timeout: 15_000,
  });
});

test("Models holds the default models, picked as the composer picks one @shared", async ({
  page,
}) => {
  await open(page, "/settings/models");
  // The picker sits in the row its label names.
  await page
    .getByText("Image Model", { exact: true })
    .first()
    .locator("xpath=../..")
    .getByRole("button")
    .click();
  await expect(page.getByRole("textbox", { name: "Search Models", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use Default", exact: true })).toBeDisabled();
});

test("Dream's models row says how many of its models it uses @shared", async ({ page }) => {
  await open(page, "/administration/dream");
  const row = page.getByText("Models", { exact: true }).last().locator("xpath=../..");
  await expect(row.getByText(/^1 of \d+$/)).toBeVisible();
});

test("Notifications offers its events", async ({ page }) => {
  await open(page, "/settings/notifications");
  await expect(page.getByRole("heading", { name: "Events", level: 3 })).toBeVisible();
});

test("An event changed from its default offers Use Default, which puts it back alone @shared", async ({
  page,
}) => {
  await open(page, "/settings/notifications");
  const finished = page.getByRole("switch", { name: "Finished", exact: true });
  const failed = page.getByRole("switch", { name: "Failed", exact: true });
  const useDefault = page.getByRole("button", { name: "Use Default", exact: true });
  await expect(finished).not.toBeChecked();
  await expect(useDefault).toHaveCount(0);
  await page.getByText("Finished", { exact: true }).click();
  await expect(finished).toBeChecked();
  await useDefault.click();
  await expect(finished).not.toBeChecked();
  await expect(useDefault).toHaveCount(0);
  // Each change saves with the other events as they stand.
  await page.reload();
  await expect(finished).not.toBeChecked();
  await expect(failed).not.toBeChecked();
});

test("Account's Sessions shows the three latest, this device first, until Show More @shared", async ({
  page,
}) => {
  const day = 24 * 3600;
  const now = Math.floor(Date.now() / 1000);
  const session = (id: string, used: number, current = false) => ({
    id,
    createdAt: (now - 20 * day) * 1000,
    usedAt: now - used * day,
    userAgent:
      id === "b" ? "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Safari/605" : "",
    current,
  });
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), singleUser: false } });
  });
  await page.route("**/api/sessions", (route) =>
    route.fulfill({
      json: [
        session("a", 5),
        session("b", 1),
        session("here", 2, true),
        session("c", 3),
        session("d", 4),
      ],
    }),
  );
  await open(page, "/settings/account");
  const rows = page.getByRole("button", { name: "Sign Out", exact: true });
  await expect(rows).toHaveCount(3);
  await expect(page.getByText("This Device", { exact: true })).toBeVisible();
  await expect(page.getByText("Safari on iPhone", { exact: true })).toBeVisible();
  // Sign Out Others ends the list's last row, Show More's.
  const more = page.getByRole("button", { name: "Show More (2)", exact: true });
  await expect(
    more.locator("..").getByRole("button", { name: "Sign Out Others", exact: true }),
  ).toBeVisible();
  await more.click();
  await expect(rows).toHaveCount(5);
  await page.getByRole("button", { name: "Show Less", exact: true }).click();
  await expect(rows).toHaveCount(3);
});

test("Settings connects a Civitai account by its key, and lets it go @shared", async ({ page }) => {
  await open(page, "/settings/connections");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Connect Civitai", exact: true });
  await form.getByLabel("API Key", { exact: true }).fill("fixture-key");
  await form.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("painter", { exact: true })).toBeVisible();
  // The first sync ends, and the key isn't shown again.
  await expect(page.getByRole("button", { name: "Sync Now", exact: true })).toBeEnabled();
  await expect(page.getByText("fixture-key")).toHaveCount(0);
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Disconnect Civitai", exact: true })
    .getByRole("button", { name: "Disconnect", exact: true })
    .click();
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
});

test("A fleet file Radiance hasn't loaded offers Reload until it has @shared", async ({ page }) => {
  let stale = true;
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.route("**/api/library/fleet", (route) =>
    route.fulfill({ json: { version: "1", models: [], stale } }),
  );
  await page.route("**/api/library/radiance/reload", (route) => {
    stale = false;
    return route.fulfill({ status: 204 });
  });
  await open(page, "/administration/radiance");
  const notice = page.getByRole("status").filter({ hasText: "Radiance needs a reload" });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(notice).toHaveCount(0);
  // Radiance's own page holds its file and its reload.
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /radiance\.yaml/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Reload Radiance/ })).toBeVisible();
});
