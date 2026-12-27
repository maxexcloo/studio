import { expect, open, test } from "./fixtures";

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
