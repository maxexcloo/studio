import { expect, isPhone, open, test } from "./fixtures";

/** Every page of Settings, Administration and Dream, by its address, with its title. */
const PAGES = {
  settings: {
    account: "Account",
    appearance: "Appearance",
    characters: "Characters",
    chat: "Chat",
    connections: "Connections",
    dream: "Dream",
    mcp: "MCP",
    models: "Models",
    notifications: "Notifications",
    shortcuts: "Keyboard Shortcuts",
    stats: "Stats",
  },
  administration: {
    about: "About",
    assistant: "Assistant",
    connections: "Connections",
    dream: "Dream",
    files: "Files",
    generation: "Generation",
    groups: "Groups",
    loras: "LoRAs",
    models: "Models",
    performance: "Performance",
    plugins: "Plugins",
    quality: "Quality",
    radiance: "Radiance",
    templates: "Templates",
    upkeep: "Upkeep",
    usage: "Usage",
    users: "Users",
    workers: "Workers",
  },
  "dream-settings": { discards: "Discards", projects: "Projects", taste: "Taste" },
};

for (const [base, pages] of Object.entries(PAGES))
  test(`Every page of ${base} keeps one title, edge and gap @shared`, async ({ page }) => {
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
    const found: Record<string, unknown> = {};
    for (const [id, title] of Object.entries(pages)) {
      if (Object.keys(found).length) await page.locator(`nav a[href="/${base}/${id}"]`).click();
      else await open(page, `/${base}/${id}`);
      const heading = page.getByRole("heading", { name: title, exact: true, level: 2 });
      await expect(heading, `${id} shows its title once`).toHaveCount(1);
      const body = heading.locator("xpath=ancestor::*[contains(@class,'group/section')]");
      await expect(body.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0);
      found[id] = await body.evaluate(async (el) => {
        const entering = el.getAnimations().map((a) => a.finished.catch(() => {}));
        await Promise.all(entering);
        const [bar, first] = [...el.children]
          .filter((c) => c.getClientRects().length)
          .map((c) => c.getBoundingClientRect());
        const title = [...el.querySelectorAll("h2")].find((h) => h.getClientRects().length)!;
        const { left, top, height } = title.getBoundingClientRect();
        return [left, top, height, first!.left, first!.top - bar!.bottom].map(Math.round);
      });
    }
    const [first] = Object.values(found);
    for (const [id, at] of Object.entries(found)) expect(at, id).toEqual(first);
  });
