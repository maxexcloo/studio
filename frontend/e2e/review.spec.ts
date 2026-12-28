import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { chooseView, closeFilters, openFilters, pick, pickFilter, viewButton } from "./helpers";

/** Scopes Review's API reads and bulk marks to this test's generated items (Review has no Search). */
async function scopeReview(
  page: Parameters<typeof openFilters>[0],
  request: Parameters<typeof generate>[0],
  ids: number[],
) {
  const allow = new Set(ids);
  const idQuery = ids.map((id) => `id=${id}`).join("&");
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("review") !== "pending") return route.continue();
    const res = await route.fetch();
    const { nextCursor: _, ...data } = (await res.json()) as {
      items?: { id: number }[];
      nextCursor?: string;
    };
    const items = (data.items ?? []).filter((m) => allow.has(m.id));
    return route.fulfill({ response: res, json: { ...data, items } });
  });
  await page.route(/\/api\/gallery\/counts\?/, async (route) => {
    const res = await route.fetch();
    const data = (await res.json()) as Record<string, number>;
    const remaining = (await (
      await request.get(
        `/api/media?kind=image&review=pending&verdict=neutral&viewed=false&ids=true&${idQuery}`,
      )
    ).json()) as { ids?: number[] };
    return route.fulfill({ response: res, json: { ...data, review: remaining.ids?.length ?? 0 } });
  });
  await page.route("**/api/media/bulk", async (route) => {
    const body = route.request().postDataJSON() as {
      action?: string;
      query?: string;
      except?: number[];
    };
    const params = new URLSearchParams(body.query ?? "");
    for (const id of ids) params.append("id", String(id));
    return route.continue({
      postData: JSON.stringify({ ...body, query: params.toString() }),
    });
  });
  await open(page, "/images");
  await chooseView(page, "Review");
}

// A routed read may still be running as a test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("Review deals unrated results to like, dislike, skip and undo without Search or Import @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A triaged lagoon");
  const ids = (await generate(request, { prompt, count: 3 })).results;
  await scopeReview(page, request, ids);
  // Review omits Search and Import from its toolbar.
  await expect(page.getByRole("textbox", { name: "Search Images", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Search Images", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Import", exact: true })).toHaveCount(0);
  const left = viewButton(page);
  await expect(left).toHaveText(/\D3 Left$/);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  // Desktop judges by key, phones by the deck's buttons.
  const judge = async (name: string, key: string) =>
    isPhone(page) ? button(name).click() : page.keyboard.press(key);
  await judge("Like", "f");
  await expect(left).toContainText("2 Left");
  await judge("Dislike", "d");
  await expect(left).toContainText("1 Left");
  await judge("Skip", "s");
  await expect(page.getByText("All Caught Up", { exact: true })).toBeVisible();
  await button("Undo").click();
  await expect(button("Skip")).toBeEnabled();
  await expect(left).toContainText("1 Left");

  // Undo shows at once and saves a moment later.
  const items = async () =>
    (
      await Promise.all(
        ids.map(
          async (id) =>
            (await (await request.get(`/api/media/${id}`)).json()) as {
              verdict: string;
              review: string;
            },
        ),
      )
    )
      .map((m) => (m.verdict === "neutral" ? `neutral, ${m.review}` : m.verdict))
      .sort();
  await expect.poll(items).toEqual(["hide", "neutral, pending", "star"]);
});

test("Skip in Review saves a double-tapped card's like, and Undo takes it back and marks the card again @shared", async ({
  page,
  request,
}) => {
  const ids = (await generate(request, { prompt: unique("A tapped lagoon"), count: 2 })).results;
  await scopeReview(page, request, ids);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const [like, skip, left] = [button("Like"), button("Skip"), viewButton(page)];
  const verdicts = async () =>
    (
      await Promise.all(
        ids.map(async (id) => {
          const m = (await (await request.get(`/api/media/${id}`)).json()) as {
            verdict: string;
            review: string;
          };
          return `${m.verdict}, ${m.review}`;
        }),
      )
    ).sort();
  await expect(left).toHaveText(/\D2 Left$/);
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await page
    .locator("[class*='isolate touch-none'] > :not([aria-hidden])")
    .first()
    .locator("img")
    .last()
    .dblclick();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await skip.click();
  await expect(left).toHaveText(/\D1 Left$/);
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await expect.poll(verdicts).toEqual(["neutral, pending", "star, pending"]);

  await button("Undo").first().click();
  await expect(left).toHaveText(/\D2 Left$/);
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await expect.poll(verdicts).toEqual(["neutral, pending", "neutral, pending"]);

  // The mark still counts, and a card without one is only skipped.
  await skip.click();
  await expect(left).toHaveText(/\D1 Left$/);
  await skip.click();
  await expect(page.getByText("All Caught Up", { exact: true })).toBeVisible();
  await expect.poll(verdicts).toEqual(["neutral, reviewed", "star, pending"]);
});

test("Review's info button opens the shown result's Details @shared", async ({ page, request }) => {
  const prompt = unique("A described delta");
  const ids = (await generate(request, { prompt })).results;
  await scopeReview(page, request, ids);
  await expect(viewButton(page)).toHaveText(/\D1 Left$/);
  await page.getByRole("button", { name: "Details" }).first().click();
  const sheet = page.getByRole("dialog", { name: "Details" });
  await expect(sheet.getByText(prompt)).toBeVisible();
  await expect(sheet.getByRole("heading").filter({ hasText: "File" })).toBeVisible();
});

test("Review's Details adds the shown result to a collection and stays on its card @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A collected curlew"),
    name = unique("Curlews");
  const ids = (await generate(request, { prompt })).results;
  await request.post("/api/gallery/collections", { data: { name, mediaIds: [] } });
  await scopeReview(page, request, ids);
  await page.getByRole("button", { name: "Details" }).first().click();
  const sheet = page.getByRole("dialog", { name: "Details" });
  await sheet.getByRole("button", { name: "More", exact: true }).click();
  const rows = (await page.getByRole("menu").getByRole("menuitem").allTextContents()).map((row) =>
    row.trim(),
  );
  // Character lists whoever other tests have saved.
  const people = rows.includes("Character");
  expect(rows).toEqual([
    "Open",
    "Add to Collection",
    "Add to Dream Project",
    ...(people ? ["Character", "Chat About This"] : ["Chat About This", "New Character…"]),
    "Report…",
  ]);
  await pick(page, "Add to Collection");
  const row = page.getByRole("menuitemcheckbox", { name, exact: true });
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", "true");
  await expect(sheet.getByText(prompt)).toBeVisible();
  // The page is out of reach until its menu and sheet close.
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden({ timeout: 500 });
  }).toPass();
  await expect(viewButton(page)).toHaveText(/\D1 Left$/);
});

test("Review's Use Default puts back Unrated and Unviewed @shared", async ({ page, request }) => {
  await generate(request, { prompt: unique("A reviewed reef") });
  await open(page, "/images");
  await chooseView(page, "Review");
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  const panel = await openFilters(page);
  const reset = panel.getByRole("button", { name: "Use Default", exact: true });
  const choice = (group: string, name: string) =>
    panel
      .getByRole("radiogroup", { name: group, exact: true })
      .getByRole("radio", { name, exact: true });
  await expect(reset).toBeDisabled();
  await pickFilter(panel, "Rating", "Any");
  await expect(reset).toBeEnabled();
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  await reset.click();
  await expect(choice("Rating", "Unrated")).toBeChecked();
  await expect(choice("Viewed", "Unviewed")).toBeChecked();
  await expect(reset).toBeDisabled();
  await closeFilters(panel);
});

test("Review's Mark Viewed menu marks older items viewed and leaves the current card @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("An aged harbour");
  const [older] = (await generate(request, { prompt })).results;
  const [newer] = (await generate(request, { prompt })).results;
  await scopeReview(page, request, [older!, newer!]);
  const left = viewButton(page);
  await expect(left).toHaveText(/\D2 Left$/);

  await page.getByRole("button", { name: "Mark Viewed", exact: true }).click();
  await page.getByRole("menuitem", { name: "Older Than Current Card", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Mark Older Viewed", exact: true })
    .getByRole("button", { name: "Mark Viewed", exact: true })
    .click();
  await expect(left).toHaveText(/\D1 Left$/);

  const stateOf = async (id: number) =>
    (await (await request.get(`/api/media/${id}`)).json()) as {
      viewedAt?: number;
      review: string;
    };
  await expect.poll(async () => (await stateOf(older)).review).toBe("reviewed");
  expect((await stateOf(older)).viewedAt).toBeTruthy();
  expect((await stateOf(newer)).review).toBe("pending");

  await page.getByRole("button", { name: "Mark Viewed", exact: true }).click();
  await page.getByRole("menuitem", { name: "Mark All Viewed", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Mark All Viewed", exact: true })
    .getByRole("button", { name: "Mark Viewed", exact: true })
    .click();
  await expect(page.getByText("All Caught Up", { exact: true })).toBeVisible();
  await expect.poll(async () => (await stateOf(newer)).review).toBe("reviewed");
});
