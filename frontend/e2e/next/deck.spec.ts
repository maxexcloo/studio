import type { APIRequestContext, Page } from "@playwright/test";

import { expect, open, test, unique, upload } from "../fixtures";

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
  return page.locator("[class*='touch-none']").first();
}

for (const kind of ["image", "video"]) {
  test(`A ${kind} card is judged by swiping it @shared`, async ({ page, request }) => {
    const front = await showCard(page, request, kind);
    const box = (await front.boundingBox())!;
    const verdict = page.waitForRequest(
      (sent) =>
        sent.method() === "PUT" && sent.url().includes("/api/plugins/dream/cards/9001/verdict"),
    );
    await page.route("**/api/plugins/dream/cards/9001/verdict", (route) =>
      route.fulfill({ json: {} }),
    );
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 200, y, { steps: 10 });
    await page.mouse.up();
    expect((await verdict).postDataJSON()).toMatchObject({ action: "dislike" });
  });
}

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
    const swipe = (dx: number) => async () => {
      const box = (await front.boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y, { steps: 10 });
      await page.mouse.up();
    };
    const button = (name: string) => () => page.getByRole("button", { name, exact: true }).click();
    for (const [id, judge] of [
      [9001, swipe(-150)],
      [9002, button("Accept")],
      [9003, swipe(150)],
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
