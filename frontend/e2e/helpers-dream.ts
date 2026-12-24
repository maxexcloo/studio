import type { APIRequestContext, Page } from "@playwright/test";

import { expect, open, unique, upload } from "./fixtures";

/** Answers the deck with `count` ready cards of the item, prompted `prompt 1` onwards. */
export async function routeCards(
  page: Page,
  api: APIRequestContext,
  id: number,
  kind: string,
  prompt: string,
  count = 1,
) {
  const media = { ...(await (await api.get(`/api/media/${id}`)).json()), kind };
  const card = {
    choices: null,
    createdAt: 1,
    format: "single",
    inputs: {},
    jobs: [{ id: 1, model: "fixture-image", media: [media] }],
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
          jobs: [{ ...card.jobs[0], media: [{ ...media, title: `${prompt} ${i + 1}` }] }],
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
  const face = page.getByRole("button", { name: "Details" }).first();
  await expect(face).toBeVisible();
  // The top card: the one the stack leaves interactive.
  return page.locator("[class*='touch-none'] > :not([inert])").first();
}
