import { expect, test } from "./fixtures";

// Studio runs single-user here, so a signed-out or unreachable account is the one response
// it can't produce: these mock /api/me alone.

test("A failed single sign-on keeps Studio behind Sign In @shared", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: { title: "Sign in to Studio" } }),
  );
  await page.goto("/images?sign-in=failed");
  await expect(page.getByRole("heading", { name: "Welcome Back", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText("Single sign-on did not complete. Try again.");
  await expect(page.getByRole("link", { name: "Sign In", exact: true })).toHaveAttribute(
    "href",
    "/api/auth/login",
  );
  await expect(page.getByRole("navigation", { name: "Creative Modes" })).toHaveCount(0);
});

test("An unreachable Studio offers Retry, which opens it once it answers @shared", async ({
  page,
}) => {
  test.slow();
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 503, json: { title: "Studio is starting" } }),
  );
  await page.goto("/images");
  const alert = page.getByRole("alert").filter({ hasText: "Can't Reach Studio" });
  // Studio rides out a restart for 20 s before saying so.
  await expect(alert).toBeVisible({ timeout: 30_000 });
  await page.unroute("**/api/me");
  await alert.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Creative Modes" })).toBeVisible();
});

test("Offline, Studio says so at once rather than loading @shared", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, "onLine", { get: () => false }),
  );
  await page.goto("/images");
  const alert = page.getByRole("alert").filter({ hasText: "Can't Reach Studio" });
  await expect(alert).toContainText("You're offline.", { timeout: 5_000 });
});

test("The header keeps its modes and account actions on every screen", async ({ page }) => {
  await page.goto("/images");
  const modes = page.getByRole("navigation", { name: "Creative Modes", exact: true });
  await expect(modes.getByRole("link", { name: "Images", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(modes.getByRole("link", { name: "Videos", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await expect(page.getByText("Single-User Development", { exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings/);
  await page.getByRole("button", { name: "Close Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
});
