import type { Locator, Page } from "@playwright/test";

import { expect, isPhone, test, unique, upload } from "./fixtures";

// Once Studio's service worker takes the page, WebKit sends its requests past `page.route`.
test.use({ serviceWorkers: "block" });

/** Dream's planner names each side by what it varies. */
const sides = ["With Detailer", "Without Detailer"];

/** A ready Dream comparison of two uploads, as `GET /api/plugins/dream/comparisons` lists one. */
const dreamCard = (id: number, question: string, media: number[]) => ({
  choices: null,
  createdAt: Date.now(),
  format: "pair",
  id,
  inputs: { sides: sides.map((label) => ({ label })) },
  jobs: media.map((mediaId, index) => ({
    id: id * 10 + index,
    mediaIds: [mediaId],
    model: "fixture-image",
    progress: 1,
    status: "done",
  })),
  kind: "image",
  members: media.length,
  prompt: "A lighthouse at dusk",
  provider: "local",
  question,
  reason: "Comparing a result you kept",
  source: "comparison",
  status: "ready",
});

/** The side's name sits under or beside its media, never over it. */
async function clearOfMedia(media: Locator, caption: Locator) {
  const [picture, name] = [await media.boundingBox(), await caption.boundingBox()];
  expect(picture && name).toBeTruthy();
  const overlaps =
    name!.x < picture!.x + picture!.width &&
    name!.x + name!.width > picture!.x &&
    name!.y < picture!.y + picture!.height - 1 &&
    name!.y + name!.height > picture!.y + 1;
  expect(overlaps).toBe(false);
}

/** Serves two Dream comparisons and records the verdicts sent for them. */
async function serveDream(page: Page, media: number[]) {
  const cards = [
    dreamCard(9001, "Which LoRA?", media),
    dreamCard(9002, "Which LoRA strength?", media),
  ];
  const verdicts: unknown[] = [];
  await page.route("**/api/plugins/dream/comparisons?*", (route) =>
    route.fulfill({ json: { cards } }),
  );
  await page.route("**/api/plugins/dream/cards/*/verdict", async (route) => {
    verdicts.push(route.request().postDataJSON());
    await route.fulfill({ json: {} });
  });
  return verdicts;
}

test("Dream's comparisons wait in Comparisons, named by what differs, and a pick moves on", async ({
  page,
  request,
}) => {
  const media = [
    await upload(request, unique("Detailed") + ".png", [210, 160, 90]),
    await upload(request, unique("Plain") + ".png", [90, 120, 160]),
  ];
  const verdicts = await serveDream(page, media);
  await page.goto("/images/comparisons");
  await expect(
    page.getByRole("heading", { name: "Waiting From Dream", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(sides.join(" · ")).first()).toBeVisible();
  await page.getByRole("button", { name: "Open Comparison: Which LoRA?", exact: true }).click();
  await expect(page).toHaveURL(/\/compare\/dream\/9001$/);
  await expect(page.getByRole("heading", { name: "Which LoRA?", level: 1 })).toBeVisible();
  const phone = isPhone(page);
  // Desktop shows the sides side by side; phones show one at a time, swiped or chosen A/B.
  await expect(
    page.getByRole("radio", { name: phone ? "Scroll" : "Side by Side", exact: true }),
  ).toBeChecked();
  const tile = (name: string) =>
    page.getByRole("button", { name: `${phone ? "Open" : "Show"} ${name}`, exact: true });
  if (phone) {
    const caption = page.getByText(sides[0]!, { exact: true }).last();
    await expect(caption).toBeVisible();
    await clearOfMedia(tile(sides[0]!), caption);
    await page.getByRole("button", { name: `Show ${sides[1]}`, exact: true }).click();
    await expect(page.getByText(sides[1]!, { exact: true }).last()).toBeVisible();
    await expect(page.getByText("Image 2 of 2")).toBeVisible();
    await clearOfMedia(tile(sides[1]!), page.getByText(sides[1]!, { exact: true }).last());
  } else {
    const [first, second] = [
      await tile(sides[0]!).boundingBox(),
      await tile(sides[1]!).boundingBox(),
    ];
    expect(Math.abs(first!.y - second!.y)).toBeLessThan(2);
    expect(second!.x).toBeGreaterThanOrEqual(first!.x + first!.width - 1);
    for (const name of sides)
      await clearOfMedia(tile(name), page.getByText(name, { exact: true }).first());
  }
  // 1 picks the first side as the winner and opens the next comparison, with Undo.
  await page.keyboard.press("1");
  await expect(page).toHaveURL(/\/compare\/dream\/9002$/);
  await expect(page.getByText(`Picked ${sides[0]}`)).toBeVisible();
  expect(verdicts).toEqual([{ action: "winner", winnerId: media[0] }]);
  await page.getByRole("button", { name: "Neither", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Too Similar/ }).click();
  await expect(page).toHaveURL(/\/images\/comparisons$/);
  expect(verdicts[1]).toEqual({ action: "neither", reason: "similar" });
});

test("The Images tab counts the Dream comparisons waiting", async ({ page }) => {
  await page.route("**/api/plugins/dream/count", (route) =>
    route.fulfill({
      json: {
        image: { comparisons: 2, failed: 0, pending: 0, ready: 0 },
        video: { comparisons: 0, failed: 0, pending: 0, ready: 0 },
      },
    }),
  );
  await page.goto("/images");
  await expect(
    page
      .getByRole("navigation", { name: "Creative Modes" })
      .getByRole("link", { name: "Images", exact: true }),
  ).toHaveAccessibleDescription("2 Comparisons Waiting");
});
