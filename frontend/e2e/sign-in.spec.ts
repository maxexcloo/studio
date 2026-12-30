import { expect, losesCode, open, test } from "./fixtures";

// Studio runs single-user here, so a signed-out or unreachable account is the one response it
// can't produce: these mock it.

test("A failed single sign-on keeps Studio behind Sign In @shared", async ({ page }) => {
  await open(page, "/sign-in?sign-in=failed");
  await expect(page.getByRole("heading", { name: "Welcome Back", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText("Single sign-on didn't finish. Try again.");
  await expect(page.getByRole("link", { name: "Sign In", exact: true })).toHaveAttribute(
    "href",
    "/api/auth/login",
  );
  await expect(page.getByRole("navigation", { name: "Pages", exact: true })).toHaveCount(0);
});

test("An unreachable Studio offers Try Again, which leaves the error once it answers @shared", async ({
  page,
}) => {
  test.slow();
  await page.route("**/api/sign-in", (route) =>
    route.fulfill({ status: 503, json: { title: "Studio is starting" } }),
  );
  await open(page, "/sign-in?sign-in=signed-out");
  const heading = page.getByRole("heading", { name: "Can't Reach Studio", exact: true });
  // Studio rides out a restart for 20 s before saying so.
  await expect(heading).toBeVisible({ timeout: 30_000 });
  await page.unroute("**/api/sign-in");
  await page.getByRole("button", { name: "Try Again", exact: true }).click();
  await expect(heading).toBeHidden();
});

test("A signed-out account is kept behind Sign In @shared", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: { title: "Sign in to Studio" } }),
  );
  // Single sign-on would leave for its provider, so Studio says it signs in locally.
  await page.route("**/api/sign-in", (route) =>
    route.fulfill({ json: { mode: "local", setUp: false } }),
  );
  await open(page, "/images");
  await expect(page.getByRole("heading", { name: "Welcome Back", exact: true })).toBeVisible();
});

test("A session that ends in an open tab waits at Sign In, and Studio opened afresh goes to single sign-on @shared", async ({
  context,
  page,
}) => {
  let left = 0;
  await page.route("**/api/auth/login", (route) => {
    left++;
    return route.fulfill({ contentType: "text/html", body: "<h1>Provider</h1>" });
  });
  await page.route("**/api/sign-in", (route) =>
    route.fulfill({ json: { mode: "oidc", setUp: false } }),
  );
  const stream = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/events");
  await open(page, "/videos");
  await expect(page.getByRole("navigation", { name: "Pages", exact: true })).toBeVisible();
  await stream;
  for (const path of ["**/api/me", "**/api/events?*"])
    await page.route(path, (route) =>
      route.fulfill({ status: 401, json: { title: "Sign in to Studio" } }),
    );
  // The event stream opens again and finds the session gone.
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(page).toHaveURL(/\/sign-in\?sign-in=ended&next=%2Fvideos$/);
  await expect(page.getByRole("link", { name: "Sign In", exact: true })).toBeVisible();
  expect(left).toBe(0);
  // The page leaves for the provider before it has loaded.
  await page.goto("/videos", { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: "Provider", exact: true })).toBeVisible();
});

test("A session that ends as the connection drops code still loading waits at Sign In too @shared", async ({
  context,
  page,
}) => {
  await page.route("**/api/sign-in", (route) =>
    route.fulfill({ json: { mode: "oidc", setUp: false } }),
  );
  const loading = await losesCode(page, "item-dialogs");
  const stream = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/events");
  await open(page, "/videos");
  await stream;
  await loading.asked;
  for (const path of ["**/api/me", "**/api/events?*"])
    await page.route(path, (route) =>
      route.fulfill({ status: 401, json: { title: "Sign in to Studio" } }),
    );
  await context.setOffline(true);
  loading.lose();
  await context.setOffline(false);
  await expect(page).toHaveURL(/\/sign-in\?sign-in=ended&next=%2Fvideos$/);
  await expect(page.getByRole("link", { name: "Sign In", exact: true })).toBeVisible();
});

test("A Sign Out that fails says so and leaves the page as it was @shared", async ({ page }) => {
  // Single-user mode has no Sign Out.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), singleUser: false } });
  });
  await page.route("**/api/auth/logout", (route) =>
    route.fulfill({ status: 500, json: { error: "Studio couldn't sign out." } }),
  );
  await open(page, "/images");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sign Out", exact: true }).click();
  await expect(page.getByText("Studio couldn't sign out.")).toBeVisible();
  await expect(page).toHaveURL(/\/images$/);
});

test("Offline, Studio says so at once rather than loading @shared", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, "onLine", { get: () => false }),
  );
  await open(page, "/images");
  await expect(page.getByText("You're offline.")).toBeVisible({ timeout: 5_000 });
});

test("A sign-in proxy whose session ended gets its login, then the page left @shared", async ({
  page,
}) => {
  // The proxy sends every request to a login on another origin until someone signs in there.
  let signedIn = false;
  await page.route("**/api/**", (route) => {
    const to = new URL(route.request().url());
    return signedIn || to.pathname === "/api/auth/return"
      ? route.fallback()
      : route.fulfill({ status: 302, headers: { location: "https://login.example/" } });
  });
  await page.route("**/api/auth/return?*", (route) => {
    if (signedIn) return route.fallback();
    signedIn = true;
    return route.fulfill({
      contentType: "text/html",
      body: `<a href="${route.request().url()}">Log In</a>`,
    });
  });
  // The page leaves for the login before it has loaded.
  await page.goto("/videos", { waitUntil: "commit" });
  await page.getByRole("link", { name: "Log In", exact: true }).click();
  await expect(page).toHaveURL(/\/videos$/);
  await expect(page.getByRole("navigation", { name: "Pages", exact: true })).toBeVisible();
});
