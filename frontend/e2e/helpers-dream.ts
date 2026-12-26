import type { APIRequestContext, Page } from "@playwright/test";

import { expect, open, unique, upload } from "./fixtures";

/** Answers the deck with `count` ready cards of the item, or one of each item, prompted `prompt 1` onwards. */
export async function routeCards(
  page: Page,
  api: APIRequestContext,
  id: number | number[],
  kind: string,
  prompt: string,
  count = Array.isArray(id) ? id.length : 1,
) {
  const media = await Promise.all(
    [id].flat().map(async (n) => ({ ...(await (await api.get(`/api/media/${n}`)).json()), kind })),
  );
  const card = {
    choices: null,
    createdAt: 1,
    format: "single",
    inputs: {},
    kind,
    members: 1,
    provider: "radiance",
    reason: "",
    source: "explore",
    status: "ready",
  };
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({
      json: {
        // Each card's result is titled as Dream titles what it makes.
        cards: Array.from({ length: count }, (_, i) => ({
          ...card,
          id: 9001 + i,
          prompt: `${prompt} ${i + 1}`,
          jobs: [
            {
              id: 1,
              model: "fixture-image",
              media: [{ ...media[i % media.length], title: `${prompt} ${i + 1}` }],
            },
          ],
        })),
      },
    }),
  );
}

export async function showCard(page: Page, api: APIRequestContext, kind: string, count = 1) {
  // Its own pixels: Studio keeps one item for the same file, and an earlier spec's events for it
  // could reach this page.
  const colour = [0, 1, 2].map(() => Math.floor(Math.random() * 256));
  const id = await upload(api, `${unique("Swipe")}.png`, colour);
  await routeCards(page, api, id, kind, "A swiped card", count);
  await open(page, "/dream");
  if (kind === "video") {
    await page.getByRole("button", { name: /^Images\b/ }).click();
    await page.getByRole("menuitemradio", { name: /^Videos\b/ }).click();
  }
  const face = page.getByRole("button", { name: "Details" }).first();
  await expect(face).toBeVisible();
  // The top card: the one the stack leaves interactive.
  return page.locator("[class*='touch-none'] > :not([inert])").first();
}
