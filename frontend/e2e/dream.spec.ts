import type { Page } from "@playwright/test";

import { expect, isPhone, test, unique, upload } from "./fixtures";

// Dream runs paused on the spec Studio, so these serve its deck: two cards over the spec's own
// uploads, with Dream on for the account.
test.use({ serviceWorkers: "block" });

const card = (id: number, prompt: string, mediaId: number) => ({
  choices: [],
  createdAt: Date.now(),
  format: "single",
  id,
  inputs: { idea: "project", project: "Coastal Light", models: ["fixture-image"] },
  jobs: [
    { id: id * 10, mediaIds: [mediaId], model: "fixture-image", progress: 100, status: "done" },
  ],
  kind: "image",
  members: 1,
  prompt,
  provider: "radiance",
  reason: "Following the project brief for Coastal Light",
  source: "project",
  status: "ready",
});

/** Serves the deck and records each verdict and Undo sent for its cards. */
async function serveDeck(page: Page, cards: ReturnType<typeof card>[]) {
  const sent: unknown[] = [];
  await page.route("**/api/plugins/dream/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json();
    await route.fulfill({
      response,
      json: { ...state, paused: false, effective: { ...state.effective, enabled: true } },
    });
  });
  await page.route("**/api/plugins/dream/cards?*", (route) => route.fulfill({ json: { cards } }));
  await page.route("**/api/plugins/dream/cards/*/verdict", async (route) => {
    const id = Number(route.request().url().split("/").at(-2));
    sent.push([route.request().method(), id, route.request().postDataJSON()]);
    await route.fulfill({ status: 204 });
  });
  return sent;
}

test("The Dream deck judges cards with its buttons and keys, and Undo takes one back", async ({
  page,
  request,
}) => {
  const prompts = [unique("A harbour at dawn"), unique("A jetty at dusk")];
  const cards = [
    card(9101, prompts[0]!, await upload(request, unique("Dawn") + ".png", [200, 150, 90])),
    card(9102, prompts[1]!, await upload(request, unique("Dusk") + ".png", [70, 90, 150])),
  ];
  const sent = await serveDeck(page, cards);
  await page.goto("/dream");
  const shown = (prompt: string) =>
    page.getByRole("group", { name: "Current Dream", exact: true }).getByRole("img", {
      name: prompt,
    });
  await expect(shown(prompts[0]!)).toBeVisible();
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(shown(prompts[1]!)).toBeVisible();
  // Phones pass with the button; desktop also answers X.
  if (isPhone(page)) await page.getByRole("button", { name: "Pass", exact: true }).click();
  else await page.keyboard.press("x");
  await expect(shown(prompts[1]!)).toBeHidden();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(shown(prompts[1]!)).toBeVisible();
  await expect
    .poll(() => sent)
    .toEqual([
      ["PUT", 9101, { action: "love" }],
      ["PUT", 9102, { action: "pass" }],
      ["DELETE", 9102, null],
    ]);
});

test("Accept keeps a card and A does the same @shared", async ({ page, request }) => {
  const prompts = [unique("A pier in fog"), unique("A breakwater at noon")];
  const cards = [
    card(9201, prompts[0]!, await upload(request, unique("Fog") + ".png", [160, 160, 170])),
    card(9202, prompts[1]!, await upload(request, unique("Noon") + ".png", [230, 200, 120])),
  ];
  const sent = await serveDeck(page, cards);
  await page.goto("/dream");
  const deck = page.getByRole("group", { name: "Current Dream", exact: true });
  await expect(deck.getByRole("img", { name: prompts[0] })).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(deck.getByRole("img", { name: prompts[1] })).toBeVisible();
  await page.keyboard.press("a");
  await expect(deck.getByRole("img", { name: prompts[1] })).toBeHidden();
  await expect
    .poll(() => sent)
    .toEqual([
      ["PUT", 9201, { action: "keep" }],
      ["PUT", 9202, { action: "keep" }],
    ]);
});
