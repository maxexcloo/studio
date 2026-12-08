import { expect, isPhone, test } from "./fixtures";

test("Settings › Notifications keeps each empty list on its own line", async ({ page }) => {
  await page.goto("/images");
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: /^Settings/ });
  await expect(settings.getByRole("region", { name: "Settings: Account" })).toBeVisible();
  await page.goto("/settings#notifications");
  const empty = settings.getByText("No devices get notifications.", { exact: true });
  const next = settings.getByText("Events", { exact: true });
  await expect(empty).toBeVisible();
  const [line, heading] = [await empty.boundingBox(), await next.boundingBox()];
  expect(line!.y + line!.height).toBeLessThanOrEqual(heading!.y);
  if (!isPhone(page))
    await expect(settings.getByRole("link", { name: "About", exact: true })).toBeInViewport({
      ratio: 1,
    });
});

test("The header opens Library from its icon and Appearance from ⋯ on phones", async ({ page }) => {
  await page.goto("/images");
  await expect(page.getByRole("link", { name: "Library", exact: true })).toBeVisible();
  const appearance = page.getByRole("button", { name: "Appearance", exact: true });
  if (!isPhone(page)) {
    await appearance.click();
    await expect(page.getByRole("dialog", { name: "Appearance", exact: true })).toBeVisible();
    return;
  }
  await expect(appearance).toHaveCount(0);
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Appearance", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Settings: Appearance", exact: true }),
  ).toBeVisible();
});

test("Sign Out Others leaves only this session @shared", async ({ page, playwright, baseURL }) => {
  // Single-user Studio signs in each new browser, so fresh API contexts add sessions.
  for (let index = 0; index < 2; index++) {
    const api = await playwright.request.newContext({ baseURL });
    await api.get("/api/me");
    await api.dispose();
  }
  // Every spec shares the one local account, so Studio answers as it would without ending the
  // other specs' sessions (internal/httpapi covers the revoking).
  await page.route("**/api/sessions", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    const response = await route.fetch({ method: "GET" });
    const sessions = (await response.json()) as { current: boolean }[];
    await route.fulfill({ response, json: sessions.filter((session) => session.current) });
  });
  await page.goto("/settings#account");
  const sessions = page.getByRole("region", { name: "Sessions", exact: true });
  await sessions.getByRole("button", { name: "Sign Out Others", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Sign Out Others", exact: true });
  await confirm.getByRole("button", { name: "Sign Out", exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(sessions.getByRole("table").locator("tbody tr")).toHaveCount(1);
  await expect(sessions).toContainText("This Session");
  await expect(sessions.getByRole("button", { name: "Sign Out Others" })).toHaveCount(0);
});

test("Notification events wait for a device and say why", async ({ page }) => {
  await page.goto("/settings#notifications");
  const settings = page.getByRole("dialog", { name: /^Settings/ });
  const finished = settings.getByRole("switch", { name: "Generation Finished", exact: true });
  await expect(finished).toBeDisabled();
  await expect(finished).toHaveAccessibleDescription(
    "These apply once a device gets notifications.",
  );

  await page.route("**/api/push/subscriptions", (route) =>
    route.fulfill({
      json: { devices: [{ id: "1", label: "Safari on iPhone", subscribedAt: Date.now() }] },
    }),
  );
  await page.reload();
  await expect(finished).toBeEnabled();
  await expect(finished).toBeChecked();
  await expect(
    settings.getByRole("switch", { name: "Generation Failed", exact: true }),
  ).toBeChecked();
});

test("Settings groups You then Studio, keeping each moved row reachable @shared", async ({
  page,
}) => {
  await page.goto("/settings#account");
  const settings = page.getByRole("dialog", { name: /^Settings/ });
  const region = (name: string) =>
    settings.getByRole("region", { name: `Settings: ${name}`, exact: true });
  if (!isPhone(page)) {
    const nav = settings.getByRole("navigation", { name: "Settings Sections" });
    for (const [group, sections] of [
      ["You", ["Account", "Appearance", "Notifications", "Taste"]],
      ["Studio", ["Configuration", "Defaults", "Dream Policy", "Usage", "Workers"]],
    ] as const)
      await expect(nav.getByRole("group", { name: group }).getByRole("link")).toHaveText([
        ...sections,
      ]);
  }
  const content = region("Account").getByRole("region", { name: "Content", exact: true });
  for (const name of ["Keep Recent Prompts", "Uncensored"])
    await expect(content.getByRole("switch", { name, exact: true })).toBeVisible();

  await page.goto("/settings#appearance");
  await expect(region("Appearance").getByRole("switch", { name: "Tile Captions" })).toBeVisible();

  await page.goto("/settings#workers");
  await expect(
    region("Workers").getByRole("region", { name: "Gallery Upkeep", exact: true }),
  ).toBeVisible();

  await page.goto("/settings#about");
  const deployment = region("About").getByRole("region", { name: "Deployment", exact: true });
  await expect(deployment).toContainText("Single User");
});
