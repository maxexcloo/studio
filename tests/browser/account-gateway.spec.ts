import { type Page, expect, test } from "@playwright/test";

import { fixtures, image, section, signIn, stamp } from "./fixtures";

async function accountFixture(page: Page) {
  const state = await fixtures(page);
  await signIn(page, { id: "admin", role: "administrator" });
  return state;
}

test("Administrators link, dismiss and unlink chat identities in Settings › Users with saved readback", async ({
  page,
}) => {
  const state = await accountFixture(page);
  const gateway = {
    adminTools: false,
    links: [] as { identity: string; accountId: string }[],
    pending: ["chat-member", "chat-dismiss"].map((identity) => ({ identity, firstSeenAt: stamp })),
  };
  const actions: unknown[] = [];
  await page.route("**/api/accounts/admin", (route) =>
    route.fulfill({ json: { ...state.administration, gateway } }),
  );
  await page.route("**/api/accounts/gateway-links", (route) => {
    const body = route.request().postDataJSON();
    actions.push(body);
    gateway.links = gateway.links.filter((link) => link.identity !== body.identity);
    if (body.accountId) {
      gateway.links.push({ identity: body.identity, accountId: body.accountId });
      gateway.pending = gateway.pending.filter((item) => item.identity !== body.identity);
    }
    return route.fulfill({ json: { ok: true, gateway } });
  });
  await page.route("**/api/accounts/gateway-pending/dismiss", (route) => {
    const body = route.request().postDataJSON();
    gateway.pending = gateway.pending.filter((item) => item.identity !== body.identity);
    return route.fulfill({ json: { ok: true, gateway } });
  });
  await page.goto("/settings#users");
  await page.getByRole("combobox", { name: "Account for chat-member", exact: true }).click();
  await page.getByRole("option", { name: "member@example.test", exact: true }).click();
  await page.getByRole("button", { name: "Link chat-member", exact: true }).click();
  // A linked identity leaves the awaiting list and marks its account's row.
  await expect(page.getByText("chat-member", { exact: true })).toHaveCount(0);
  const member = page.getByRole("row", { name: "member@example.test", exact: true });
  await expect(member.getByText("Chat Gateway", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Dismiss chat-dismiss", exact: true }).click();
  await expect(page.getByText("chat-dismiss", { exact: true })).toHaveCount(0);
  await section(page, "Settings", "Account");
  await section(page, "Settings", "Users");
  await member
    .getByRole("button", { name: "Actions for member@example.test", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Unlink Chat Gateway", exact: true }).click();
  await expect(member.getByText("Chat Gateway", { exact: true })).toHaveCount(0);
  expect(actions).toEqual([
    { identity: "chat-member", accountId: "member" },
    { identity: "chat-member" },
  ]);
});

test("Gateway admin access follows the switch and rolls back after a failed save", async ({
  page,
}) => {
  const state = await accountFixture(page);
  const gateway = { links: [], pending: [], adminTools: false };
  let attempts = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/accounts/admin", (route) =>
    route.fulfill({ json: { ...state.administration, gateway } }),
  );
  await page.route("**/api/accounts/gateway-admin", async (route) => {
    attempts++;
    if (attempts === 1) {
      await pending;
      return route.fulfill({ status: 503, json: { error: "Gateway settings could not be saved" } });
    }
    gateway.adminTools = route.request().postDataJSON().on;
    return route.fulfill({ json: { ok: true, adminTools: gateway.adminTools } });
  });
  await page.goto("/settings#users");
  const control = page.getByRole("switch", { name: "Chat Gateway Admin Tools", exact: true });
  await control.click({ force: true });
  await expect(control).toBeDisabled();
  await expect(control).toBeChecked();
  release();
  await expect(page.getByRole("alert")).toContainText("Gateway settings could not be saved");
  await expect(control).toBeEnabled();
  await expect(control).not.toBeChecked();
  await control.click({ force: true });
  await expect(control).toBeChecked();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.reload();
  await expect(control).toBeChecked();
  expect(attempts).toBe(2);
});

test("Personal MCP credentials can be issued, viewed again hidden until Show, rotated and revoked", async ({
  page,
}) => {
  const state = await accountFixture(page);
  const status = {
    endpoint: "https://studio.example.test/mcp",
    enabled: false,
    viewable: false,
    createdAt: "",
  };
  let issued = 0;
  let revoked = 0;
  let finishLateIssuance!: () => void;
  const lateIssuance = new Promise<void>((resolve) => {
    finishLateIssuance = resolve;
  });
  const current = () => (status.viewable ? `browser-fixture-token-${issued}` : "");
  await page.route("**/api/accounts/me", (route) =>
    route.fulfill({ json: { ok: true, account: state.ownAccount, mcp: status } }),
  );
  await page.route("**/api/accounts/mcp-token", async (route) => {
    issued++;
    Object.assign(status, { enabled: true, viewable: true, createdAt: stamp });
    if (issued === 3) await lateIssuance;
    return route.fulfill({ json: { ok: true, token: current(), createdAt: stamp } });
  });
  await page.route("**/api/accounts/mcp-token/reveal", (route) =>
    route.fulfill({ json: { ok: true, token: current() } }),
  );
  await page.route("**/api/accounts/mcp-token/revoke", (route) => {
    revoked++;
    Object.assign(status, { enabled: false, viewable: false, createdAt: "" });
    return route.fulfill({ json: { ok: true, ...status } });
  });
  await page.goto("/settings#account");
  await expect(page.getByText(status.endpoint, { exact: true })).toBeVisible();
  const setting = page.getByRole("region", { name: "MCP", exact: true });
  // Copying the URL with the token waits for a token.
  await expect(
    setting.getByRole("button", { name: "Copy URL with Token", exact: true }),
  ).toBeDisabled();
  await setting.getByRole("button", { name: "Create", exact: true }).click();
  const token = (value: string) => setting.getByText(value, { exact: true });
  const hidden = setting.getByText(/browser-fixture/);
  await expect(setting).toBeVisible();
  await expect(hidden).toHaveCount(0);
  // Each row copies its own value with a plain button: Endpoint, Token, then URL with Token.
  for (const name of ["Copy Endpoint", "Copy Token", "Copy URL with Token"])
    await expect(setting.getByRole("button", { name, exact: true })).toHaveText("Copy");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(token("browser-fixture-token-1")).toBeVisible();
  await page.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(hidden).toHaveCount(0);
  await expect(setting.getByText("Active", { exact: true })).toBeVisible();
  // Back in Account, the token is hidden until Show.
  await section(page, "Settings", "Users");
  await section(page, "Settings", "Account");
  await expect(hidden).toHaveCount(0);
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(token("browser-fixture-token-1")).toBeVisible();
  // Rotating and revoking sit in the Danger Zone and confirm first.
  const danger = page.getByRole("region", { name: "Danger Zone", exact: true });
  await danger.getByRole("button", { name: "Rotate", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Rotate Token", exact: true })
    .getByRole("button", { name: "Rotate", exact: true })
    .click();
  await expect(hidden).toHaveCount(0);
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(token("browser-fixture-token-2")).toBeVisible();
  await danger.getByRole("button", { name: "Revoke", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Revoke Token", exact: true })
    .getByRole("button", { name: "Revoke", exact: true })
    .click();
  await expect(setting.getByText("No Token", { exact: true })).toBeVisible();
  await expect(setting.getByRole("button", { name: "Show", exact: true })).toHaveCount(0);
  // A token issued while away from Account stays hidden on return.
  await setting.getByRole("button", { name: "Create", exact: true }).click();
  await expect.poll(() => issued).toBe(3);
  await section(page, "Settings", "Users");
  await section(page, "Settings", "Account");
  finishLateIssuance();
  await expect(danger.getByRole("button", { name: "Rotate", exact: true })).toBeEnabled();
  await expect(hidden).toHaveCount(0);
  expect({ issued, revoked }).toEqual({ issued: 3, revoked: 1 });
  // A token from before tokens were kept can't be shown: Rotate to view.
  status.viewable = false;
  await page.reload();
  await expect(page.getByText(/^Rotate it in the Danger Zone to view\./)).toBeVisible();
  await expect(setting.getByRole("button", { name: "Show", exact: true })).toHaveCount(0);
});

test("Sign-in gate keeps account data behind authentication", async ({ page }) => {
  await fixtures(page);
  await page.route("**/api/accounts/status", (route) =>
    route.fulfill({ json: { mode: "multi-user", signedIn: false, oidc: { label: "Pocket ID" } } }),
  );
  await page.goto("/?password=1");
  await expect(page.getByRole("button", { name: "Sign In", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign In with Pocket ID" })).toHaveAttribute(
    "href",
    "/api/accounts/oidc/start",
  );
  await expect(page.getByRole("link", { name: "Images", exact: true })).toHaveCount(0);
});

test("Signed out with single sign-on goes straight to it, and a failed return shows the form", async ({
  page,
}) => {
  await fixtures(page);
  await page.route("**/api/accounts/status", (route) =>
    route.fulfill({ json: { mode: "multi-user", signedIn: false, oidc: { label: "Pocket ID" } } }),
  );
  // A speculative import can fail as the browser leaves for the provider.
  await page.route("**/assets/DreamDeck-*.css", (route) => route.abort());
  let back = "/?sign-in=failed";
  await page.route("**/api/accounts/oidc/start", (route) =>
    // WebKit can't fulfil a redirect. Keep each simulated return fixed until the app renders it.
    route.fulfill({
      contentType: "text/html",
      body: `<script>location.replace(${JSON.stringify(back)})</script>`,
    }),
  );
  await page.goto("/", { waitUntil: "commit" });
  await expect(page).toHaveURL(back);
  await expect(page.getByText("Single sign-on did not complete. Try again.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign In", exact: true })).toBeVisible();
  back = "/?oidc-return=1";
  await page.getByRole("link", { name: "Sign In with Pocket ID" }).click();
  await expect(page).toHaveURL(back);
  await expect(page.getByText("Single sign-on did not sign you in.")).toBeVisible();
  await page.goto("/?sign-in=signed-out");
  await expect(page.getByText("Signed out.", { exact: true })).toBeVisible();
});

for (const path of ["/", "/library#characters"]) {
  test(`Single sign-on opens Studio from ${path} without a reload`, async ({ page }) => {
    const state = await fixtures(page);
    if (path === "/")
      state.gallery.push({
        id: "sign-in-result",
        type: "image",
        status: "done",
        prompt: "Saved Studio Result",
        url: image,
        thumbnailUrl: image,
        width: 1024,
        height: 1024,
        createdAt: stamp,
      });
    let signedIn = false;
    await page.route("**/api/accounts/status", (route) =>
      route.fulfill({
        json: {
          mode: "multi-user",
          signedIn,
          oidc: { label: "Pocket ID" },
          ...(signedIn && { account: { id: "admin", role: "administrator" } }),
        },
      }),
    );
    await page.route("**/api/accounts/oidc/start", (route) => {
      signedIn = true;
      return route.fulfill({
        contentType: "text/html",
        body: '<script>location.replace("/")</script>',
      });
    });

    await page.goto(path);
    if (path === "/") {
      await expect(page).toHaveURL(/\/images$/);
      await expect(
        page.getByRole("button", { name: "Gallery Filters", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Open image: Saved Studio Result", exact: true }),
      ).toBeVisible();
    } else {
      await expect(page).toHaveURL(/\/library#characters$/);
      await expect(
        page.getByRole("region", { name: "Library: People", exact: true }),
      ).toBeVisible();
    }
  });
}

test("A group without Dream hides it and leaves its route for Images", async ({ page }) => {
  await fixtures(page);
  await signIn(page, { id: "member", role: "user", features: { dream: false } });
  await page.goto("/dream");
  await expect(page).toHaveURL(/\/images$/);
  const modes = page.getByRole("navigation", { name: "Creative Modes" });
  await expect(modes.getByRole("link", { name: "Images", exact: true })).toBeVisible();
  await expect(modes.getByRole("link", { name: "Dream", exact: true })).toHaveCount(0);
});

test("Administrators save and verify per-user cloud and uncensored access through assigned groups", async ({
  page,
  isMobile,
}) => {
  const state = await accountFixture(page);
  await page.goto("/settings");
  await section(page, "Settings", "Groups");
  await page.getByRole("button", { name: "New Group", exact: true }).click();
  if (isMobile) {
    const group = page.getByRole("dialog", { name: "New Group", exact: true });
    await expect(group.getByRole("button", { name: "Cancel", exact: true })).toBeInViewport({
      ratio: 1,
    });
    await expect(group.getByRole("button", { name: "Create", exact: true })).toBeInViewport({
      ratio: 1,
    });
  }
  await page.getByRole("textbox", { name: "Group Name", exact: true }).fill("Member Cloud");
  // The ID follows the name.
  await expect(page.getByRole("textbox", { name: "Group ID", exact: true })).toHaveValue(
    "member-cloud",
  );
  const people = page.getByRole("checkbox", { name: "People", exact: true });
  await expect(people).toBeChecked();
  await expect(people).toHaveAccessibleDescription(
    "Save people and use them in Library and Composer",
  );
  await page.getByRole("checkbox", { name: "Cloud Models", exact: true }).check();
  await page.getByRole("checkbox", { name: "Uncensored", exact: true }).check();
  await page.getByRole("checkbox", { name: "LoRAs", exact: true }).check();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect
    .poll(
      () =>
        state.administration.accessProfiles.find((group) => group.id === "member-cloud")?.features
          .cloudModels,
    )
    .toBe(true);
  await section(page, "Settings", "Users");
  const member = page.getByRole("row", { name: "member@example.test", exact: true });
  await member
    .getByRole("combobox", { name: "Access Group for member@example.test", exact: true })
    .click();
  await page.getByRole("option", { name: "Member Cloud", exact: true }).click();
  await expect(
    member.getByRole("combobox", { name: "Access Group for member@example.test", exact: true }),
  ).toHaveValue("Member Cloud");
  const filter = page.getByRole("button", { name: "Filter Users", exact: true });
  await filter.click();
  const groups = page.getByRole("radiogroup", { name: "Access Group", exact: true });
  await groups.getByText("Member Cloud", { exact: true }).click();
  const users = page.getByRole("table", { name: "User Accounts", exact: true });
  await expect(users.getByRole("row")).toHaveCount(2);
  await expect(member).toBeVisible();
  await groups.getByText("All", { exact: true }).click();
  await page.keyboard.press("Escape");
  // Desktop toolbars spell their actions out; phones show their icons alone, on the description's line.
  await expect(page.getByRole("button", { name: "New User", exact: true })).toBeVisible();
  await member
    .getByRole("button", { name: "Actions for member@example.test", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Disable", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Disable User", exact: true })
    .getByRole("button", { name: "Disable", exact: true })
    .click();
  await expect(member.getByText("Disabled", { exact: true })).toBeVisible();
  expect(state.administration.accounts.find((account) => account.id === "member")?.disabled).toBe(
    true,
  );
});

test("Users change their email only behind password-protected controls", async ({ page }) => {
  await fixtures(page);
  await signIn(page, { id: "admin", role: "user" });
  await page.goto("/settings#account");
  const own = page.getByRole("region", { name: "Settings: Account", exact: true });
  await expect(own.getByText("admin@example.test", { exact: true })).toBeVisible();
  await own.getByRole("button", { name: "Change", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Email & Password", exact: true });
  await expect(dialog.getByRole("textbox", { name: "Email", exact: true })).toHaveValue(
    "admin@example.test",
  );
  await expect(
    dialog.getByRole("textbox", { name: "Current Password", exact: true }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
});

test("Administrators change roles, reset passwords and delete galleries, accounts and empty groups", async ({
  page,
}) => {
  const state = await accountFixture(page);
  Object.assign(state.administration.accounts[1], { passwordSignIn: true });
  Object.assign(state.galleryOwners, {
    member: { items: 3, images: 2, videos: 1, cloudJobs: 1, gpuMs: 150_000, bytes: 2_500_000 },
  });
  state.administration.accessProfiles.push({
    id: "empty",
    name: "Empty",
    allModels: false,
    generationProfiles: [],
    features: { cloudModels: false, loras: false, uncensoredModels: false },
  });
  const patches: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" && request.url().includes("/api/accounts/users/"))
      patches.push(request.postDataJSON());
  });
  await page.goto("/settings#users");
  const member = page.getByRole("row", { name: "member@example.test", exact: true });
  // The closing menu returns focus to its button, so its dialog waits for it to go before typing.
  const menu = async (item: string) => {
    await member
      .getByRole("button", { name: "Actions for member@example.test", exact: true })
      .click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
    await expect(
      page.getByRole("menu", { name: "Actions for member@example.test", exact: true }),
    ).toBeHidden();
  };
  await expect(
    member.getByText("2 Images · 1 Video · 1 Cloud Job · 3 GPU min", { exact: true }),
  ).toBeVisible();
  await expect(member.getByText("2.5 MB", { exact: true })).toBeVisible();
  // Administrators can't change or delete their own account here.
  await expect(
    page
      .getByRole("row", { name: "admin@example.test", exact: true })
      .getByRole("button", { name: "Actions for admin@example.test", exact: true }),
  ).toHaveCount(0);

  await member
    .getByRole("button", { name: "Actions for member@example.test", exact: true })
    .click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Make Administrator",
    "Reset Password…",
    "Reset Learnt Taste",
    /^Delete Gallery/,
    "Disable",
    "Delete",
  ]);
  await page.keyboard.press("Escape");
  await menu("Make Administrator");
  const promote = page.getByRole("dialog", { name: "Make Administrator", exact: true });
  await promote.getByRole("button", { name: "Make Administrator", exact: true }).click();
  // The role shows at once; the dialog closes when the change saves.
  await expect(member.getByText("Administrator", { exact: true })).toBeVisible();
  await expect(promote).toBeHidden();

  await menu("Reset Password…");
  const reset = page.getByRole("dialog", { name: "Reset Password", exact: true });
  await reset.getByLabel("New Password").fill("a new member password");
  await reset.getByRole("button", { name: "Reset Password", exact: true }).click();
  await expect(reset).toBeHidden();

  // A generated password resets at once and shows only until Done.
  await menu("Reset Password…");
  await reset.getByRole("button", { name: "Generate Password", exact: true }).click();
  const generated = await reset.getByLabel("Generated Password").inputValue();
  expect(generated).toHaveLength(16);
  await reset.getByRole("button", { name: "Done", exact: true }).click();
  await expect(reset).toBeHidden();

  await member
    .getByRole("button", { name: "Actions for member@example.test", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /^Delete Gallery/ }).click();
  const wipe = page.getByRole("dialog", { name: "Delete Gallery", exact: true });
  await expect(wipe).toContainText("Delete all 3 of member@example.test's gallery items");
  await wipe.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(wipe).toBeHidden();
  expect(state.galleryOwners).toEqual({});

  await menu("Delete");
  const confirm = page.getByRole("dialog", { name: "Delete User", exact: true });
  await expect(confirm).toContainText("stay on disk");
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(member).toHaveCount(0);
  expect(patches).toEqual([
    { role: "administrator" },
    { password: "a new member password" },
    { password: generated },
  ]);

  // Only a group nobody belongs to that isn't the default can go.
  await section(page, "Settings", "Groups");
  await expect(page.getByRole("row", { name: "Users", exact: true })).toContainText("Default");
  await expect(page.getByRole("combobox", { name: "Default Group", exact: true })).toHaveValue(
    "Users",
  );
  const actions = (name: string) =>
    page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await actions("Users");
  await expect(page.getByRole("menuitem", { name: "Delete", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await actions("Empty");
  await page
    .getByRole("menu", { name: "Actions for Empty" })
    .getByRole("menuitem", { name: "Delete", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Delete Group", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByRole("row", { name: "Empty", exact: true })).toHaveCount(0);
  expect(state.administration.accessProfiles.map((group) => group.id)).toEqual(["users"]);
});

test("Account menu names the account by its email and opens the account workspace", async ({
  page,
}, testInfo) => {
  await fixtures(page);
  await signIn(page, { id: "admin", role: "user", username: "admin@example.test" });
  await page.goto("/");
  const more = page.getByRole("button", { name: "Actions", exact: true });
  if (!testInfo.project.use.isMobile) {
    await more.hover();
    await expect(page.getByRole("tooltip", { name: "Actions", exact: true })).toBeVisible();
  }
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("tooltip", { name: "Actions", exact: true })).toBeHidden();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Account",
    ...(testInfo.project.use.isMobile ? ["Install Studio", "Library"] : []),
    "Settings",
    "Sign Out",
  ]);
  await expect(page.getByText("admin@example.test", { exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Sign Out", exact: true })).toBeEnabled();
  await page.getByRole("menuitem", { name: "Account", exact: true }).click();
  await expect(page).toHaveURL(/\/settings#account$/);
});

test("The Studio header keeps its home link with modes and account controls on phones", async ({
  page,
}) => {
  await fixtures(page);
  await page.goto("/videos");
  const header = page.getByRole("banner");
  const home = header.getByRole("link", { name: "Studio.", exact: true });
  await expect(home).toBeVisible();
  await expect(
    header.getByRole("navigation", { name: "Creative Modes", exact: true }),
  ).toBeVisible();
  await expect(header.getByRole("button", { name: "Appearance", exact: true })).toBeVisible();
  await expect(header.getByRole("button", { name: "Actions", exact: true })).toBeVisible();
  await home.click();
  await expect(page).toHaveURL(/\/images$/);
});
