import type { APIRequestContext, Page } from "@playwright/test";

import { expect, open, test, unique, upload } from "./fixtures";
import { closeOver, drag, turn, turnTo } from "./helpers";

// Dream's cards come from a route: the fake Radiance makes none, and a verdict would change the account.
test.use({ serviceWorkers: "block" });

const LABELS = ["With ink", "Without ink", "With grain"];

/** Dream with a comparison of three alone in its deck, and the verdicts sent for it. */
async function comparisonDeck(page: Page, request: APIRequestContext, kind: string) {
  const ids = await Promise.all(
    LABELS.map((_, i) => upload(request, `${unique("Side")}.png`, [40 + i * 60, 90, 200])),
  );
  const media = await Promise.all(
    ids.map(async (id) => ({
      ...(await (await request.get(`/api/media/${id}`)).json()),
      kind,
      title: "A compared lighthouse",
    })),
  );
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({
      json: {
        cards: [
          {
            axis: "lora",
            choices: null,
            createdAt: 1,
            format: "pair",
            id: 9101,
            inputs: {},
            jobs: media.map((m, i) => ({
              id: i + 1,
              label: LABELS[i],
              model: "fixture-image",
              media: [m],
            })),
            kind,
            members: 3,
            prompt: "A compared lighthouse",
            provider: "radiance",
            question: "Which LoRA?",
            reason: "",
            source: "comparison",
            status: "ready",
          },
        ],
      },
    }),
  );
  const verdicts: unknown[] = [];
  await page.route("**/api/plugins/dream/cards/*/verdict", (route) => {
    verdicts.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await open(page, "/dream");
  if (kind === "video") {
    await page.getByRole("button", { name: /^Images\b/ }).click();
    await page.getByRole("menuitemradio", { name: /^Videos\b/ }).click();
  }
  return { ids, verdicts };
}

for (const kind of ["image", "video"]) {
  test(`A ${kind} comparison names its sides and steps between them in place @shared`, async ({
    page,
    request,
  }) => {
    await comparisonDeck(page, request, kind);
    const sides = page.getByRole("button", { name: /^LoRA With ink 1 of 3/ });
    await expect(sides).toBeVisible();
    await expect(page.getByRole("button", { name: "Current", exact: true })).toHaveCount(0);

    await expect(page.getByRole("button", { name: "Details" }).first()).toContainText("With ink");
    await sides.click();
    await expect(page.getByRole("menu").getByText("Which LoRA?")).toBeVisible();
    await page.getByRole("menuitemradio", { name: "Without ink" }).click();
    const without = page.getByRole("button", { name: /^LoRA Without ink 2 of 3/ });
    await expect(without).toBeVisible();

    // A verdict judges the side shown; the switch then offers the rest, the judged one off.
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    const next = page.getByRole("button", { name: /^LoRA With ink 1 of 3/ });
    await expect(next).toBeVisible();
    await next.click();
    await expect(page.getByRole("menuitemradio", { name: /Without ink/ })).toBeDisabled();
  });
}

test("A comparison's Full Screen swipes between its sides, each named, and judges nothing", async ({
  page,
  request,
}) => {
  const { ids, verdicts } = await comparisonDeck(page, request, "image");
  const shows = (at: number) => expect(page).toHaveURL(new RegExp(`/images/${ids[at]}\\?`));
  // The bars', then the name Full Screen keeps in their place.
  const named = (label: string) =>
    page.locator("[data-viewer]").getByText(label, { exact: true }).filter({ visible: true });
  await page.getByRole("button", { name: "Full Screen", exact: true }).first().click();
  await shows(0);
  await expect(named(LABELS[0]!)).toHaveCount(1);
  await turnTo(page, true, ids[1]!);
  await expect(named(LABELS[1]!)).toHaveCount(1);
  await page.keyboard.press("c");
  await expect(page.locator(".pswp")).not.toHaveClass(/pswp--ui-visible/);
  await expect(named(LABELS[1]!)).toHaveCount(1);
  await turnTo(page, true, ids[2]!);
  await expect(named(LABELS[2]!)).toHaveCount(1);
  await page.keyboard.press("c");
  await expect(page.locator(".pswp")).toHaveClass(/pswp--ui-visible/);
  // It stops at the last side.
  await turn(page, true);
  const { height, width } = page.viewportSize()!;
  await drag(page, [width / 2, height / 2], -200, 0);
  await page.waitForTimeout(500);
  await shows(2);
  await closeOver(page, /^\/dream$/);
  // The card comes back on the side last looked at.
  await expect(page.getByRole("button", { name: /^LoRA With grain 3 of 3/ })).toBeVisible();
  await page.waitForTimeout(500);
  expect(verdicts).toEqual([]);
});

test("Sides of one size keep their zoom as they are flicked between @shared", async ({
  page,
  request,
}) => {
  const { ids } = await comparisonDeck(page, request, "image");
  await page.getByRole("button", { name: "Full Screen", exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`/images/${ids[0]}\\?`));
  const picture = page.locator(".pswp__item:not([aria-hidden='true']) .pswp__img").last();
  const width = async () => Math.round((await picture.boundingBox())?.width ?? 0);
  await expect.poll(width).toBeGreaterThan(0);
  const fitted = await width();
  // The viewer takes its keys once it has opened.
  await expect(async () => {
    await page.keyboard.press("+");
    expect(await width()).toBeGreaterThan(fitted);
  }).toPass();
  const zoomed = await width();
  await turnTo(page, true, ids[1]!);
  await expect.poll(width).toBe(zoomed);
});
