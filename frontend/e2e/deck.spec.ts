import type { APIRequestContext, Locator, Page } from "@playwright/test";

import { expect, open, test, unique, upload } from "./fixtures";

// Dream's cards come from a route: the fake Radiance makes none, and a verdict would change the account.
test.use({ serviceWorkers: "block" });

async function showCard(page: Page, api: APIRequestContext, kind: string, count = 1) {
  const id = await upload(api, `${unique("Swipe")}.png`, [120, 90, 200]);
  const media = { ...(await (await api.get(`/api/media/${id}`)).json()), kind };
  const card = {
    choices: null,
    createdAt: 1,
    format: "single",
    id: 9001,
    inputs: {},
    jobs: [{ id: 1, model: "fixture-image", media: [media] }],
    kind,
    members: 1,
    prompt: "A swiped card",
    provider: "radiance",
    reason: "",
    source: "explore",
    status: "ready",
  };
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({
      json: { cards: Array.from({ length: count }, (_, i) => ({ ...card, id: 9001 + i })) },
    }),
  );
  await open(page, "/dream");
  const face = page.getByRole("button", { name: "Details" }).first();
  await expect(face).toBeVisible();
  // The top card: the one the stack leaves interactive.
  return page.locator("[class*='touch-none'] > :not([inert])").first();
}

/** Drags the card from its middle by `dx` and `dy`. */
async function drag(page: Page, front: Locator, dx: number, dy: number) {
  const box = (await front.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
}

/** The action of the verdict the card gets next. */
async function verdict(page: Page) {
  const sent = page.waitForRequest(
    (each) =>
      each.method() === "PUT" && each.url().includes("/api/plugins/dream/cards/9001/verdict"),
  );
  await page.route("**/api/plugins/dream/cards/9001/verdict", (route) =>
    route.fulfill({ json: {} }),
  );
  return async () => (await sent).postDataJSON().action;
}

for (const kind of ["image", "video"]) {
  test(`A ${kind} card is judged by swiping it @shared`, async ({ page, request }) => {
    const front = await showCard(page, request, kind);
    const action = await verdict(page);
    await drag(page, front, -200, 0);
    expect(await action()).toBe("dislike");
  });
}

for (const [way, dx, dy, action] of [
  ["right accepts", 150, 0, "keep"],
  ["left dislikes", -150, 0, "dislike"],
  ["up likes", 0, -250, "like"],
] as const) {
  test(`A swipe ${way} a card`, async ({ page, request }) => {
    const front = await showCard(page, request, "image");
    const sent = await verdict(page);
    await drag(page, front, dx, dy);
    expect(await sent()).toBe(action);
  });
}

test("A short drag leaves the card in place", async ({ page, request }) => {
  const front = await showCard(page, request, "image");
  let judged = false;
  await page.route("**/api/plugins/dream/cards/9001/verdict", (route) => {
    judged = true;
    return route.fulfill({ json: {} });
  });
  // Past the slop that starts a drag, short of what any flick needs.
  await drag(page, front, 14, 0);
  await expect(front).toHaveCSS("transform", "none");
  await expect(page.getByRole("button", { name: "Details" }).first()).toBeVisible();
  expect(judged).toBe(false);
});

test("A swipe down opens the card's details", async ({ page, request }) => {
  const front = await showCard(page, request, "image");
  await drag(page, front, 0, 150);
  await expect(page.getByRole("dialog", { name: "Details", exact: true })).toBeVisible();
});

test.describe("with motion", () => {
  test.use({ reducedMotion: "no-preference" });

  test("Each card after a verdict arrives in place, whether swiped or judged by button", async ({
    page,
    request,
  }) => {
    const front = await showCard(page, request, "image", 4);
    await page.route("**/api/plugins/dream/cards/*/verdict", (route) =>
      route.fulfill({ json: {} }),
    );
    const button = (name: string) => () => page.getByRole("button", { name, exact: true }).click();
    for (const [id, judge] of [
      [9001, () => drag(page, front, -150, 0)],
      [9002, button("Accept")],
      [9003, () => drag(page, front, 0, -250)],
    ] as const) {
      const sent = page.waitForRequest((each) =>
        each.url().includes(`/api/plugins/dream/cards/${id}/verdict`),
      );
      await judge();
      await sent;
      await expect(front).toHaveCSS("opacity", "1");
      await expect(front).toHaveCSS("transform", "none");
    }
  });
});

const verdicts = (page: Page, status = 200) => {
  const sent: unknown[] = [];
  void page.route("**/api/plugins/dream/cards/9001/verdict", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status, json: {} });
  });
  return sent;
};

test("Holding Dislike offers its reasons and does not hide the card @shared", async ({
  page,
  request,
}) => {
  await showCard(page, request, "image");
  const sent = verdicts(page);
  // An open menu hides the page from role queries, so the button is found by its label.
  const dislike = page.locator('button[aria-label="Dislike"]');
  const touch = { button: 0, isPrimary: true, pointerId: 1, pointerType: "touch" };
  await dislike.dispatchEvent("pointerdown", touch);
  await expect(page.getByRole("menu")).toBeVisible();
  await dislike.dispatchEvent("pointerup", touch);
  await dislike.dispatchEvent("click");
  await page.getByRole("menuitem", { name: "Glitch" }).click();
  await expect.poll(() => sent).toEqual([{ action: "dislike", reason: "glitch" }]);
});

test("A refused verdict brings the card back and leaves nothing to undo @shared", async ({
  page,
  request,
}) => {
  await showCard(page, request, "image");
  const sent = verdicts(page, 500);
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect.poll(() => sent.length).toBe(1);
  await expect(page.getByRole("button", { name: "Details" })).toContainText("A swiped card");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
});

test("A judged card leaves before Studio answers @shared", async ({ page, request }) => {
  await showCard(page, request, "image");
  // Studio never answers, so only a card that leaves at once passes.
  await page.route("**/api/plugins/dream/cards/9001/verdict", () => {});
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("button", { name: "Details" })).toHaveCount(0);
});
