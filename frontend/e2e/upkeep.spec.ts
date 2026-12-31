import { expect, isPhone, open, test } from "./fixtures";

test("Upkeep's Preview says what it found on its own row @shared", async ({ page }) => {
  await open(page, "/administration/upkeep");
  const preview = page.getByRole("button", { name: "Run Preview", exact: true });
  await preview.click();
  await expect(page.getByText(/^Would map \d+ · \d+ left orphaned$/)).toBeVisible();
  await expect(preview).toBeInViewport();
});

test("Upkeep's Export Settings links to the YAML export without secrets @shared", async ({
  page,
  request,
}) => {
  await open(page, "/administration/upkeep");
  const link = page.getByRole("link", { name: "Export", exact: true });
  await expect(link).toHaveAttribute("href", "/api/settings/export");
  const res = await request.get("/api/settings/export");
  expect(res.status()).toBe(200);
  const body = await res.text();
  expect(body).toContain("# Exported from Studio.");
});

test("A run that fails says so: in desktop's corner, in a phone's header", async ({ page }) => {
  await page.route("**/api/library/normalise", (route) =>
    route.fulfill({ status: 500, json: { error: "Couldn't read the catalogue." } }),
  );
  await open(page, "/administration/upkeep");
  await page.getByRole("button", { name: "Run Preview", exact: true }).click();
  const notice = page.getByRole("status").filter({ hasText: "Couldn't read the catalogue." });
  await expect(notice).toBeVisible();
  await expect(page.locator("[data-kb-top-layer]").filter({ has: notice })).toHaveCount(
    isPhone(page) ? 0 : 1,
  );
  // Dismissed, it leaves Settings open under it.
  await notice.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(notice).toBeHidden();
  await expect(page.getByRole("button", { name: "Run Preview", exact: true })).toBeVisible();
});

test("A fleet file Radiance hasn't loaded offers Reload until it has", async ({ page }) => {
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
  // A phone's Administration shows its own over the shell's, which shows first and is then covered.
  const shownIn = isPhone(page)
    ? page.getByRole("dialog", { name: "Radiance", exact: true }).getByRole("status")
    : notice;
  await shownIn.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(notice).toHaveCount(0);
  // Radiance's own page holds its file and its reload.
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /radiance\.yaml/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Reload Radiance/ })).toBeVisible();
});

test("Upkeep keeps each task with its hours and how it stands @shared", async ({ page }) => {
  const saved = () =>
    page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        new URL(r.url()).pathname.startsWith("/api/admin/settings/background.captions-window") &&
        r.ok(),
    );
  await page.route("**/api/admin/gallery/descriptions", async (route) => {
    const response = await route.fetch();
    const tasks = [
      { id: "captions", nextRun: "2026-01-01T14:00:00Z", state: "hours", waiting: 12 },
    ];
    await route.fulfill({ response, json: { ...(await response.json()), tasks } });
  });
  await open(page, "/administration/upkeep");
  const box = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Titles & Captions", exact: true }) });
  await expect(box.getByText("12 waiting until 01:00, or until Studio is idle.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Run Catch Up", exact: true })).toBeEnabled();
  // Unset, a task keeps Upkeep's hours; a start alone makes a span, and Use Default puts it back.
  const hours = box.locator("[data-slot=select]");
  await expect(hours).toHaveText(/Default · 01:00 – 07:00/);
  await hours.getByRole("button").click();
  let done = saved();
  await page.getByRole("option", { name: "22:30", exact: true }).click();
  expect((await done).request().postDataJSON()).toEqual({ value: "22:30-04:30" });
  await expect(hours).toHaveCount(2);
  done = saved();
  await box.getByRole("button", { name: "Use Default", exact: true }).click();
  await done;
  await expect(hours).toHaveCount(1);
});

test("Upkeep's groups run A–Z, then the one that only acts @shared", async ({ page }) => {
  await open(page, "/administration/upkeep");
  const groups = page
    .getByRole("dialog", { name: "Administration", exact: true })
    .getByRole("heading", { level: 3 });
  await expect(groups.last()).toHaveText("Orphaned Metadata");
  const settings = (await groups.allTextContents()).slice(0, -1);
  expect(settings).toContain("Server");
  expect(settings).toEqual(settings.toSorted((a, b) => a.localeCompare(b, "en-AU")));
});
