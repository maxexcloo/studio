import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, isPhone, test, unique } from "./fixtures";

// Dream runs paused on the spec Studio, so these serve its deck: two cards over the spec's own
// generations, which the deck names by their prompts, with Dream on for the account.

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

/** A result of the prompt, which the deck shows under that name. */
const made = async (request: APIRequestContext, prompt: string) =>
  (await generate(request, { prompt })).results[0]!;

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
  await page.route("**/api/plugins/dream/cards?*", (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind");
    return route.fulfill({ json: { cards: cards.filter((each) => each.kind === kind) } });
  });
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
    card(9101, prompts[0]!, await made(request, prompts[0]!)),
    card(9102, prompts[1]!, await made(request, prompts[1]!)),
  ];
  const sent = await serveDeck(page, cards);
  await page.goto("/dream");
  const shown = (prompt: string) =>
    page.getByRole("group", { name: "Current Dream", exact: true }).getByRole("img", {
      name: prompt,
    });
  await expect(shown(prompts[0]!)).toBeVisible();
  // Touch screens have no tooltips, so phones name each verdict under its button.
  const names = page.getByRole("group", { name: "Dream Actions", exact: true }).getByText("Accept");
  if (isPhone(page)) await expect(names).toBeVisible();
  else await expect(names).toHaveCount(0);
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(shown(prompts[1]!)).toBeVisible();
  // Phones dislike with the button; desktop also answers D, as the viewer does.
  if (isPhone(page)) await page.getByRole("button", { name: "Dislike", exact: true }).click();
  else await page.keyboard.press("d");
  await expect(shown(prompts[1]!)).toBeHidden();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(shown(prompts[1]!)).toBeVisible();
  await expect
    .poll(() => sent)
    .toEqual([
      ["PUT", 9101, { action: "like" }],
      ["PUT", 9102, { action: "dislike" }],
      ["DELETE", 9102, null],
    ]);
});

test("Each kind keeps its Undo while the other shows @shared", async ({ page, request }) => {
  const prompt = unique("A lighthouse in rain");
  const sent = await serveDeck(page, [card(9301, prompt, await made(request, prompt))]);
  await page.goto("/dream");
  const deck = page.getByRole("group", { name: "Current Dream", exact: true });
  await expect(deck.getByRole("img", { name: prompt })).toBeVisible();
  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(deck.getByRole("img", { name: prompt })).toBeHidden();
  const media = page.getByRole("radiogroup", { name: "Dream Media", exact: true });
  await media.getByText(/^Videos/).click();
  await media.getByText(/^Images/).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(deck.getByRole("img", { name: prompt })).toBeVisible();
  await expect
    .poll(() => sent)
    .toEqual([
      ["PUT", 9301, { action: "like" }],
      ["DELETE", 9301, null],
    ]);
});

test("Details shows why Dream made a result and the result's own details @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A sea cave at low tide");
  await serveDeck(page, [card(9401, prompt, await made(request, prompt))]);
  await page.goto("/dream");
  await page.getByRole("button", { name: "Generation Details", exact: true }).click();
  const details = page.getByRole("complementary", { name: "Generation Details", exact: true });
  await expect(details.getByText("Why Dream Made This", { exact: true })).toBeVisible();
  await expect(details.getByRole("heading", { name: "Prompt", exact: true })).toBeVisible();
});

test("Edit in Composer keeps the Dream result @shared", async ({ page, request }) => {
  const prompt = unique("A tide pool at noon");
  const sent = await serveDeck(page, [card(9501, prompt, await made(request, prompt))]);
  await page.goto("/dream");
  await page.getByRole("button", { name: "AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit in Composer", exact: true }).click();
  await expect.poll(() => sent).toEqual([["PUT", 9501, { action: "keep" }]]);
});

test("Dream Settings says what Dream is doing, and the quota counts from a reset @shared", async ({
  page,
}) => {
  await page.route("**/api/plugins/dream/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json();
    await route.fulfill({
      response,
      json: {
        ...state,
        error: "",
        paused: false,
        status: "waiting",
        effective: { ...state.effective, enabled: true, images: true, videos: false },
        image: { ...state.image, admitted: 3, limit: 10, used: 1 },
      },
    });
  });
  await page.route("**/api/plugins/dream/cards?*", (route) =>
    route.fulfill({ json: { cards: [] } }),
  );
  await page.goto("/dream");
  await expect(page.getByText("1/10 images since reset", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Dream Menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Dream Settings…", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Dream Settings", exact: true });
  await expect(sheet.getByRole("status", { name: "Dream Status", exact: true })).toHaveText(
    "Dream works when the queue is free.",
  );
});

test("A project's Style box suggests a style from its name and Brief @shared", async ({ page }) => {
  await page.goto("/dream/projects");
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Project", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(unique("Tide Pools"));
  await dialog.getByRole("button", { name: "Suggest Style", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "Style", exact: true })).toHaveValue(
    "A deterministic Studio fixture reply.",
  );
});

test("A result made from another image shows it as Original beside Current @shared", async ({
  page,
  request,
}) => {
  const original = unique("A rock pool");
  const remade = unique("A rock pool at dusk");
  const parentId = await made(request, original);
  const [media] = (
    await generate(request, { prompt: remade }, "done", { action: "edit", parentId })
  ).results;
  await serveDeck(page, [card(9601, remade, media!)]);
  await page.goto("/dream");
  const deck = page.getByRole("group", { name: "Current Dream", exact: true });
  await expect(deck.getByRole("img", { name: remade })).toBeVisible();
  await deck.getByRole("tab", { name: "Original", exact: true }).click();
  await expect(deck.getByRole("img", { name: original })).toBeVisible();
  await deck.getByRole("tab", { name: "Current", exact: true }).click();
  await expect(deck.getByRole("img", { name: remade })).toBeVisible();
});

test("Accept keeps a card and A does the same @shared", async ({ page, request }) => {
  const prompts = [unique("A pier in fog"), unique("A breakwater at noon")];
  const cards = [
    card(9201, prompts[0]!, await made(request, prompts[0]!)),
    card(9202, prompts[1]!, await made(request, prompts[1]!)),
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

test("A paused deck offers one Resume, which resumes Dream @shared", async ({ page }) => {
  await page.route("**/api/plugins/dream/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json();
    await route.fulfill({
      response,
      json: { ...state, paused: true, effective: { ...state.effective, enabled: true } },
    });
  });
  const resumed = page.waitForRequest(
    (request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/plugins/dream/resume",
  );
  await page.route("**/api/plugins/dream/resume", (route) => route.fulfill({ status: 204 }));
  await page.goto("/dream");
  await expect(page.getByText("Dream is paused.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume Dream", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await resumed;
});

test("Dream's views are Dream, Projects and Past, and Past filters and accepts a discard @shared", async ({
  page,
  request,
}) => {
  const prompts = [unique("A kept lighthouse"), unique("A discarded lighthouse")];
  const media = [await made(request, prompts[0]!), await made(request, prompts[1]!)];
  const result = (index: number, choice: string, hidden = false) => ({
    key: `next:${index}`,
    mediaId: media[index],
    kind: "image",
    prompt: prompts[index],
    choice,
    decidedAt: Date.now(),
    hidden,
  });
  const asked: (string | null)[] = [];
  await page.route("**/api/plugins/dream/past?*", (route) => {
    const choice = new URL(route.request().url()).searchParams.get("choice");
    asked.push(choice);
    const results = [result(0, "keep"), result(1, "pass", true)].filter(
      ({ choice: each }) => !choice || (choice === "kept") === (each !== "pass"),
    );
    return route.fulfill({
      json: {
        results,
        nextCursor: "",
        week: {
          made: 5,
          decided: 4,
          kept: 2,
          reasons: [
            { reason: "taste", count: 2 },
            { reason: "skip", count: 1 },
          ],
        },
      },
    });
  });
  const kept = page.waitForRequest(
    (sent) =>
      sent.method() === "POST" &&
      sent.url().endsWith(`/api/plugins/dream/discarded/${media[1]}/accept`),
  );
  await page.route("**/api/plugins/dream/discarded/*/accept", (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.goto("/dream");
  await page.getByRole("button", { name: "Dream View", exact: true }).click();
  const views = page.getByRole("menuitem");
  await expect(views).toHaveText(["Dream", "Projects", "Past"]);
  await views.filter({ hasText: "Past" }).click();
  await expect(page).toHaveURL(/\/dream\/past$/);
  await expect(
    page.getByText(
      "This week: 5 made · 4 decided · 2 kept · Disliked for Not My Taste (2), No Reason (1)",
    ),
  ).toBeVisible();
  const past = page.getByLabel("Past", { exact: true });
  await expect(past.getByRole("img", { name: prompts[0] })).toBeVisible();
  await expect(past.getByRole("img", { name: prompts[1] })).toBeVisible();
  await page
    .getByRole("radiogroup", { name: "Past Verdicts", exact: true })
    .getByText("Discarded", { exact: true })
    .click();
  await expect(past.getByRole("img", { name: prompts[0] })).toBeHidden();
  await past.getByRole("button", { name: `Accept ${prompts[1]}`, exact: true }).click();
  await kept;
  expect(asked).toContain("discarded");
});
