import { expect, isPhone, open, test, unique } from "./fixtures";

/** A page of each layer, whose menu lists the rest. */
const LAYERS = ["settings/account", "administration/about", "dream-settings/taste"];

for (const first of LAYERS)
  test(`Every page beside ${first} keeps one title, edge and gap @shared`, async ({ page }) => {
    test.skip(isPhone(page), "A phone's header holds the title");
    // Files needs studio-agent, and Users and Groups more than the one user.
    await page.route("**/api/settings/deployment", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...(await response.json()), agent: true, singleUser: false },
      });
    });
    await page.route("**/api/library/files", (route) =>
      route.fulfill({
        json: {
          files: [
            { directory: "models", name: "a.gguf", path: "/models/a.gguf", size: 1, modified: 1 },
          ],
          disks: [],
        },
      }),
    );
    await open(page, `/${first}`);
    const links = page.getByRole("navigation", { name: / Sections$/ }).getByRole("link");
    await expect(links.first()).toBeVisible();
    const found: Record<string, unknown> = {};
    for (const title of await links.allInnerTexts()) {
      await links.filter({ hasText: new RegExp(`^${title}$`) }).click();
      const heading = page.getByRole("heading", { name: title, exact: true, level: 2 });
      await expect(heading, `${title} shows its title once`).toHaveCount(1);
      const body = heading.locator("xpath=ancestor::*[contains(@class,'group/section')]");
      await expect(body.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
      found[title] = await body.evaluate(async (el) => {
        const entering = el.getAnimations().map((a) => a.finished.catch(() => {}));
        await Promise.all(entering);
        const [bar, first] = [...el.children]
          .filter((c) => c.getClientRects().length)
          .map((c) => c.getBoundingClientRect());
        const heading = [...el.querySelectorAll("h2")].find((h) => h.getClientRects().length)!;
        const { left, top, height } = heading.getBoundingClientRect();
        return [left, top, height, first!.left, first!.top - bar!.bottom].map(Math.round);
      });
    }
    const [place] = Object.values(found);
    for (const [title, at] of Object.entries(found)) expect(at, title).toEqual(place);
  });

test("Users creates a user and deletes it @shared", async ({ page }) => {
  const name = unique("Robin");
  // Accounts are for several people, which single-user mode hides; the account routes still answer.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), singleUser: false } });
  });
  await open(page, "/administration/users");
  await page.getByRole("button", { name: "New User", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New User", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  // Single-user mode signs accounts in by single sign-on identity, so no password shows.
  await dialog.getByRole("textbox", { name: "Sign-In Identity", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  const more = page.getByRole("button", {
    name: `More for ${name}`,
    exact: true,
  });
  await expect(more).toBeVisible();
  await more.click();
  await expect(page.getByRole("menuitem", { name: /^Copy Sign-In ID/ })).toBeVisible();
  // An administrator has everything, so only a user is given a group.
  const group = page.getByRole("menuitem", { name: "Group", exact: true });
  await expect(group).toBeVisible();
  await page.getByRole("menuitem", { name: "Make Administrator", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Make Administrator", exact: true })
    .click();
  await more.click();
  await expect(page.getByRole("menuitem", { name: "Make User", exact: true })).toBeVisible();
  await expect(group).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: /^Delete/ })
    .getByRole("button", { name: /^Delete/ })
    .click();
  await expect(more).toHaveCount(0);
});
