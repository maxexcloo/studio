import { expect, open, test } from "../fixtures";

// Studio runs single-user here, so a signed-out or unreachable account is the one response it
// can't produce: these mock /api/sign-in alone.

test("A failed single sign-on keeps Studio behind Sign In @shared", async ({ page }) => {
  await open(page, "/sign-in?sign-in=failed");
  await expect(page.getByRole("heading", { name: "Welcome Back", exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Single sign-on did not complete. Try again.");
  await expect(page.getByRole("link", { name: "Sign In", exact: true })).toHaveAttribute(
    "href",
    "/api/auth/login?return=%2Fnext%2F",
  );
  await expect(page.getByRole("tablist")).toHaveCount(0);
});

// Parity gap: Retry on the unreachable screen does not leave it once Studio answers.
test.fixme("An unreachable Studio offers Retry, which leaves the error once it answers @shared", async ({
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
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(heading).toBeHidden();
});

// Parity gap: a signed-out account's /api/me 401 does not lead to Sign In; the app shell stays.
test.fixme("A signed-out account is kept behind Sign In @shared", async ({ page }) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ status: 401, json: { title: "Sign in to Studio" } }),
  );
  await open(page, "/images");
  await expect(page.getByRole("heading", { name: "Welcome Back", exact: true })).toBeVisible();
});

// Parity gap: offline shows no "You're offline." message.
test.fixme("Offline, Studio says so at once rather than loading @shared", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, "onLine", { get: () => false }),
  );
  await open(page, "/images");
  await expect(page.getByText("You're offline.")).toBeVisible({ timeout: 5_000 });
});
