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
