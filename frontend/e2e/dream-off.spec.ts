import { expect, test } from "./fixtures";

test.use({ serviceWorkers: "block" });

test("Dream turned off by the policy offers the administrator Dream Policy @shared", async ({
  page,
}) => {
  // Dream Policy is Studio-wide, so the deck is served as the policy leaves it rather than set.
  await page.route("**/api/plugins/dream/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json();
    await route.fulfill({
      response,
      json: { ...state, effective: { ...state.effective, enabled: false }, locked: ["enabled"] },
    });
  });
  await page.goto("/dream");
  await expect(page.getByText("Dream is off.", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Open Dream Policy", exact: true }).click();
  await expect(page).toHaveURL(/\/settings#dream-policy$/);
});
