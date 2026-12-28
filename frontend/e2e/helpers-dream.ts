import type { APIRequestContext, Page } from "@playwright/test";

import { expect, open, unique, upload } from "./fixtures";

/** `count` ready cards of the item, or one of each item, prompted `prompt 1` onwards. */
async function readyCards(
  api: APIRequestContext,
  id: number | number[],
  kind: string,
  prompt: string,
  count = Array.isArray(id) ? id.length : 1,
) {
  const media = await Promise.all(
    [id].flat().map(async (n) => ({ ...(await (await api.get(`/api/media/${n}`)).json()), kind })),
  );
  // Each card's result is titled as Dream titles what it makes.
  return Array.from({ length: count }, (_, i) => ({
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
    id: 9001 + i,
    prompt: `${prompt} ${i + 1}`,
    jobs: [
      {
        id: 1,
        model: "fixture-image",
        media: [{ ...media[i % media.length], title: `${prompt} ${i + 1}` }],
      },
    ],
  }));
}

/** Answers the deck with `readyCards`. */
export async function routeCards(page: Page, ...of: Parameters<typeof readyCards>) {
  const cards = await readyCards(...of);
  await page.route("**/api/plugins/dream/cards?*", (route) => route.fulfill({ json: { cards } }));
}

/** Answers Morning Picks with `readyCards`, less those `judged`, and something of each it sums up. */
export async function routeMorning(page: Page, ...of: Parameters<typeof readyCards>) {
  const cards = await readyCards(...of);
  const judged = new Set<number>();
  await page.route("**/api/plugins/dream/morning", (route) =>
    route.fulfill({
      json: {
        builtAt: 1,
        cards: cards.filter((c) => !judged.has(c.id)),
        learnt: [
          {
            kind: "model",
            name: "fixture-image",
            modelName: "Fixture Image",
            liked: 0,
            decided: 0,
          },
          { kind: "tag", name: "harbour", liked: 5, decided: 6 },
          { kind: "tag", name: "neon", liked: 0, decided: 4 },
        ],
        unliked: [
          { model: "fixture-video", modelName: "Fixture Video", results: 6, tookMs: 2_520_000 },
        ],
      },
    }),
  );
  return judged;
}

/** Dream with a card of each item in its deck and in Morning Picks. */
export async function morningDeck(page: Page, api: APIRequestContext, ids: number[]) {
  await routeCards(page, api, ids, "image", "Morning study");
  await routeMorning(page, api, ids, "image", "Morning study");
  await open(page, "/dream");
  await expect(page.getByRole("button", { name: "Details" }).first()).toBeVisible();
}

export async function morningPicks(...of: Parameters<typeof morningDeck>) {
  await morningDeck(...of);
  await of[0].getByRole("button", { name: "Open", exact: true }).click();
  await expect(of[0].getByRole("dialog", { name: "Morning Picks" })).toBeVisible();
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
  // The top card: the one the stack leaves interactive. `isolate` tells the stack from the date
  // scrubber of a gallery page kept behind it.
  return page.locator("[class*='isolate touch-none'] > :not([inert])").first();
}
