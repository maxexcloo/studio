import { expect, open, test, unique, upload } from "./fixtures";
import { routeCards } from "./helpers-dream";

// Dream's cards come from a route: the fake Radiance makes none.
test.use({ serviceWorkers: "block" });

test("An empty Dream page fetches on while Studio still counts ready cards @shared", async ({
  page,
  request,
}) => {
  const id = await upload(request, `${unique("Refill")}.png`, [60, 140, 200]);
  await routeCards(page, request, id, "image", "A refilled card");
  // The first answer runs dry, as when the newest page is all judged.
  let calls = 0;
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    calls++ ? route.fallback() : route.fulfill({ json: { cards: [] } }),
  );
  const kind = { comparisons: 0, failed: 0, pending: 0, ready: 3 };
  await page.route("**/api/plugins/dream/count", (route) =>
    route.fulfill({ json: { image: kind, video: kind } }),
  );
  await open(page, "/dream");
  await expect(page.getByRole("button", { name: "Details" }).first()).toContainText(
    "A refilled card",
  );
  await expect(page.getByText("No More Images")).toHaveCount(0);
});

test("A paused, empty Dream shows only No More Images and resumes from its menu @shared", async ({
  page,
}) => {
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({ json: { cards: [] } }),
  );
  const resumed = page.waitForRequest("**/api/plugins/dream/resume");
  await page.route("**/api/plugins/dream/resume", (route) => route.fulfill({ json: {} }));
  await open(page, "/dream");
  await expect(page.getByText("No More Images")).toBeVisible();
  await expect(page.getByText("Dream Is Paused")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Resume", exact: true }).click();
  await resumed;
});

test("An empty deck at its limit says when more come and offers the other kind @shared", async ({
  page,
}) => {
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({ json: { cards: [] } }),
  );
  const none = { comparisons: 0, failed: 0, pending: 0, ready: 0 };
  await page.route("**/api/plugins/dream/count", (route) =>
    route.fulfill({ json: { image: none, video: { ...none, ready: 85 } } }),
  );
  await page.route("**/api/plugins/dream/state", async (route) => {
    const json = await (await route.fetch()).json();
    const image = { ...json.image, limit: 200, used: 200 };
    await route.fulfill({ json: { ...json, image, paused: false } });
  });
  await open(page, "/dream");
  await expect(page.getByText("No More Images")).toBeVisible();
  await expect(page.getByText(/^Today's limit is reached\. More from \d\d:\d\d\.$/)).toBeVisible();
  await page.getByRole("button", { name: "Show 85 Videos" }).click();
  await expect(page.getByRole("button", { name: /^Videos/ })).toBeVisible();
});

test("Dream's menu shows why it waits and when it resumes @shared", async ({ page }) => {
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({ json: { cards: [] } }),
  );
  await page.route("**/api/plugins/dream/state", async (route) => {
    const json = await (await route.fetch()).json();
    const resumesAt = Date.now() + 3_600_000;
    await route.fulfill({
      json: {
        ...json,
        paused: false,
        status: "quota_reached",
        error: "Cloud Limit Reached",
        resumesAt,
      },
    });
  });
  await open(page, "/dream");
  await expect(page.getByText("No More Images")).toBeVisible();
  await page.getByRole("button", { name: "More" }).click();
  await expect(page.getByText(/Cloud Limit Reached · Resumes \d\d:\d\d/)).toBeVisible();
});

test("Dream suggests what its passes taught to avoid, for Confirm @shared", async ({ page }) => {
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({ json: { cards: [] } }),
  );
  await page.route("**/api/plugins/taste/profile", async (route) => {
    // The edit is answered here, so the shared account keeps its own dislikes.
    if (route.request().method() !== "GET") return route.fulfill({ json: {} });
    const json = await (await route.fetch()).json();
    const ask = { id: 1, kind: "avoid", phrase: "clowns", count: 6, suggested: true };
    await route.fulfill({ json: { ...json, asks: [...(json.asks ?? []), ask] } });
  });
  const saved = page.waitForRequest(
    (r) => r.url().endsWith("/api/plugins/taste/profile") && r.method() === "PATCH",
  );
  await open(page, "/dream");
  await expect(page.getByText("Avoid “clowns” everywhere?")).toBeVisible();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  expect((await saved).postDataJSON().dislikes.refs).toContainEqual({
    kind: "words",
    id: "clowns",
    never: true,
  });
  await expect(page.getByText("Avoid “clowns” everywhere?")).toHaveCount(0);
  await expect(page.getByText("Added “clowns” to Never", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(/\/dream-settings\/taste$/);
});

test("Dream's menu shows its status and withdraws every failed card after confirming the count @shared", async ({
  page,
  request,
}) => {
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({ json: { cards: [] } }),
  );
  // Read once here: a state fetched inside the route may still be under way as the test ends.
  const state = await (await request.get("/api/plugins/dream/state")).json();
  const failed = (n: number) => ({ comparisons: 0, failed: n, pending: 0, ready: 0 });
  await page.route("**/api/plugins/dream/state", (route) =>
    route.fulfill({ json: { ...state, counts: { image: failed(2), video: failed(212) } } }),
  );
  const withdrawn = page.waitForRequest("**/api/plugins/dream/failed/withdraw");
  await page.route("**/api/plugins/dream/failed/withdraw", (route) =>
    route.fulfill({ json: { withdrawn: 214 } }),
  );
  await open(page, "/dream");
  await page.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("menuitem", { name: "Status…" })).toHaveCount(0);
  await expect(page.getByRole("menu").first()).toContainText(/Images\s*\d+/);
  await page.getByRole("menuitem", { name: /^Withdraw Failed…/ }).click();
  await expect(page.getByRole("dialog", { name: "Withdraw Failed Cards" })).toContainText(
    "214 failed cards",
  );
  await page.getByRole("button", { name: "Withdraw", exact: true }).click();
  await withdrawn;
});
