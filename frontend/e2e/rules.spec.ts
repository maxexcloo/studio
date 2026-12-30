// The Owner's Rules in DESIGN.md that a page can be asked about, checked on the screens used most.
import type { Page } from "@playwright/test";

import { expect, open, type Seeded, settled, test } from "./fixtures";

const everyday = [
  "/images",
  "/create",
  "/dream",
  "/iterate",
  "/chat",
  "/administration/loras",
  "/administration/models",
  "/dream-settings/projects",
  "/dream-settings/settings",
  "/dream-settings/suggestions",
  "/dream-settings/taste",
  "/administration/templates",
  "/settings/account",
  "/settings/appearance",
  "/settings/models",
];

async function shown(page: Page, route: string) {
  await open(page, route);
  await expect(page.locator("button:visible").first()).toBeVisible();
  await settled(page);
}

/** Buttons, tabs and menu rows in view whose short label runs onto a second line. */
const wrapped = (page: Page) =>
  page.evaluate(() => {
    const out = new Set<string>();
    for (const control of document.querySelectorAll("button, [role=tab], [role^=menuitem]")) {
      const box = control.getBoundingClientRect();
      if (!box.width || box.bottom < 0 || box.top > innerHeight) continue;
      if (!control.checkVisibility({ visibilityProperty: true })) continue;
      const leaves = control.querySelectorAll("*:not(:has(*))");
      for (const leaf of leaves.length ? leaves : [control]) {
        const text = leaf.textContent?.trim() ?? "";
        if (!text || text.length > 30) continue;
        const style = getComputedStyle(leaf);
        const range = document.createRange();
        range.selectNodeContents(leaf);
        const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.4;
        if (range.getBoundingClientRect().height > line * 1.6) out.add(text);
      }
    }
    return [...out];
  });

// Each screen is a test of its own, so a slow machine has the whole time allowed for one.
for (const route of [...everyday, "an item"]) {
  const at = (seeded: Seeded) => (route === "an item" ? `/images/${seeded.media[0]}` : route);

  test(`${route}: no button, tab or menu label wraps on a 390 px screen @shared`, async ({
    page,
    seeded,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await shown(page, at(seeded));
    expect(await wrapped(page)).toEqual([]);
  });

  test(`${route}: models show by name, never by ID @shared`, async ({ page, seeded }) => {
    const models = (await (await page.request.get("/api/models")).json()) as {
      data: { id: string; name: string }[];
    };
    const ids = models.data.filter((m) => m.id !== m.name).map((m) => m.id);
    expect(ids.length).toBeGreaterThan(0);
    await shown(page, at(seeded));
    // A tool call another spec typed into a chat is the person's own words.
    const text = (await page.locator("body").innerText()).replace(/^fixture:.*$/gm, "");
    expect(ids.filter((id) => text.includes(id))).toEqual([]);
  });
}

test("No menu holds a single action @shared", async ({ page, seeded }) => {
  for (const route of ["/images", `/images/${seeded.media[0]}`, "/chat", "/dream", "/iterate"]) {
    await shown(page, route);
    // What an open viewer covers is hidden.
    const triggers = page.locator(
      "[aria-haspopup=menu]:visible:not(:disabled):not([inert] *, [aria-hidden=true] *)",
    );
    const names = new Set<string>();
    for (let i = 0; i < (await triggers.count()); i++) {
      const trigger = triggers.nth(i);
      // One row's menu stands for its list's.
      const name = ((await trigger.getAttribute("aria-label")) ?? "").replace(/ for .*/, " for");
      if (!name || names.has(name)) continue;
      names.add(name);
      await trigger.click();
      const menu = page.getByRole("menu").last();
      await expect(menu).toBeVisible();
      // A lone choice keeps its menu; a lone action is its own button (`Menu` `lone`).
      if ((await menu.getByRole("menuitem").count()) === 1)
        expect(await menu.locator("[role^=menuitem]").count(), `${route}: ${name}`).not.toBe(1);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    }
  }
});
