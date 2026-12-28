import { expect, open, test, unique } from "./fixtures";

test("A project's waiting results open in the deck, narrowed to it @shared", async ({ page }) => {
  const project = {
    archived: false,
    brief: { description: "A lighthouse at dusk", avoid: "" },
    cards: 2,
    constraints: {},
    coverIds: [],
    enabled: true,
    favoured: false,
    id: 9311,
    localTaste: false,
    name: unique("Coast"),
    stats: { discarded: 0, kept: 0, liked: 0, missed: 0, review: null, share: 0 },
    unseen: 2,
    version: 1,
  };
  await page.route("**/api/plugins/dream/projects", (route) =>
    route.fulfill({ json: { projects: [project] } }),
  );
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: `More for ${project.name}` }).click();
  const deck = page.waitForRequest(
    (r) =>
      new URL(r.url()).pathname === "/api/plugins/dream/cards" &&
      new URL(r.url()).searchParams.get("project") === String(project.id),
  );
  await page.getByRole("menuitem", { name: "Show in Dream" }).click();
  await deck;
  await expect(page).toHaveURL(/\/dream$/);
  // Both kinds are dealt, and the deck's menu says so.
  await expect(page.getByRole("button", { name: /^All\b/ })).toBeVisible();
});
