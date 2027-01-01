import { expect, test, unique } from "./fixtures";
import { pick, shown, viewerAction, viewerReady, withLoras } from "./helpers";
import { createChat, log, openChat, say } from "./helpers-chat";

test("A generation's card shows what it ran with, and Edit & Run queues a changed copy @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Calls");
  await openChat(page, { id, title });
  const prompt = unique("A heron at dawn");
  await say(page, `fixture:tool generate ${JSON.stringify({ prompt, models: ["fixture-image"] })}`);
  const tiles = log(page).locator(`a[data-id]${shown}`);
  await expect(tiles).toHaveCount(1);
  await expect(log(page).getByText("Generated 1 Image", { exact: true })).toBeVisible();
  // The card shows the prompt it ran, besides the message that asked for it.
  await expect(
    log(page)
      .locator("p")
      .filter({ hasText: new RegExp(`^${prompt}$`) }),
  ).toHaveCount(1);

  // The card's own More, beside its Open.
  await log(page)
    .getByRole("button", { name: "Open", exact: true })
    .locator("..")
    .getByRole("button", { name: "More", exact: true })
    .click();
  await pick(page, "Edit & Run…");
  const editor = page.getByRole("dialog", { name: "Edit & Run", exact: true });
  const changed = unique("A heron at dusk");
  await editor.getByRole("textbox", { name: "Prompt", exact: true }).fill(changed);
  await editor.getByRole("button", { name: "Run", exact: true }).click();
  await expect(editor).toBeHidden();

  // The new call joins the thread as the person's own, with its own result.
  await expect(log(page).getByText(/^Run by You/)).toBeVisible();
  await expect(
    log(page)
      .locator("p")
      .filter({ hasText: new RegExp(`^${changed}$`) }),
  ).toHaveCount(1);
  await expect(tiles).toHaveCount(2);
  await expect(log(page).getByText("Generated 1 Image", { exact: true })).toHaveCount(2);
});

test("A disliked result still shows in its chat, opens in the viewer and can be undone @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Disliked");
  await openChat(page, { id, title });
  const prompt = unique("A teapot on a shelf");
  await say(page, `fixture:tool generate ${JSON.stringify({ prompt, models: ["fixture-image"] })}`);
  const tile = log(page).locator(`a[data-id]${shown}`);
  await expect(tile).toHaveCount(1);
  const media = await tile.getAttribute("data-id");
  expect(
    (await request.put(`/api/media/${media}/verdict`, { data: { verdict: "hide" } })).ok(),
  ).toBe(true);
  // The gallery leaves it out, the chat doesn't.
  const gallery = await (await request.get(`/api/media?origin-ref=${id}`)).json();
  expect(gallery.items).toHaveLength(0);
  await page.reload();
  await expect(tile).toHaveCount(1);
  await tile.click();
  await viewerReady(page);
  await viewerAction(page, "Undo Dislike");
  await expect
    .poll(async () => (await (await request.get(`/api/media/${media}`)).json()).verdict)
    .toBe("neutral");
});

test("A run still going stops from its card in Chat, and a picture shows no rating until it has one @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Stops");
  await openChat(page, { id, title });
  const prompt = `fixture:slow ${unique("A heron at dusk")}`;
  await say(page, `fixture:tool generate ${JSON.stringify({ prompt, models: ["fixture-image"] })}`);
  await log(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(log(page).getByText("Stopped", { exact: true })).toBeVisible();
  await expect(log(page).getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);

  await say(
    page,
    `fixture:tool generate ${JSON.stringify({ prompt: unique("A heron at noon"), models: ["fixture-image"] })}`,
  );
  const tile = log(page).locator(`a[data-id]${shown}`);
  await expect(tile).toHaveCount(1);
  await expect(tile.getByRole("button", { name: "Like", exact: true })).toBeHidden();
});

test("A run of one model stops from over its results @shared", async ({ page, request }) => {
  const { id, title } = await createChat(request, "Batch");
  await openChat(page, { id, title });
  const prompt = `fixture:slow ${unique("Herons at dusk")}`;
  await say(
    page,
    `fixture:tool generate ${JSON.stringify({ prompt, count: 4, models: ["fixture-image"] })}`,
  );
  const controls = log(page).getByRole("toolbar", { name: "Run Actions", exact: true });
  await expect(controls).toHaveCount(1);
  const tile = log(page).locator("[data-job]").first();
  await expect(tile).toBeVisible();
  expect((await controls.boundingBox())!.y).toBeLessThan((await tile.boundingBox())!.y);
  await controls.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(controls).toHaveCount(0);
});

test("A card keeps its height while its jobs are read, so the thread below it stays put @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Steady");
  await openChat(page, { id, title });
  await say(
    page,
    `fixture:tool generate ${JSON.stringify({ prompt: unique("A still pond"), models: ["fixture-image"] })}`,
  );
  const tiles = log(page).locator(`a[data-id]${shown}`);
  await expect(tiles).toHaveCount(1);
  const card = log(page).locator("div.rounded-lg.border").last();
  const made = (await card.boundingBox())!.height;

  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/jobs\?.*\bid=/, async (route) => {
    await held;
    await route.continue();
  });
  const reading = page.waitForRequest(/\/api\/jobs\?.*\bid=/);
  await page.reload();
  await reading;
  await expect.poll(async () => (await card.boundingBox())?.height).toBe(made);
  await expect(tiles).toHaveCount(0);
  release();
  await expect(tiles).toHaveCount(1);
  expect((await card.boundingBox())!.height).toBe(made);
});

test("A card follows its run as it goes and shows the result when it ends, without a reload @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Follows");
  await page.clock.install();
  await openChat(page, { id, title });
  const tiles = log(page).locator(`a[data-id]${shown}`);
  const going = log(page).locator("[data-job]");
  // Earlier runs, so the one followed is not alone in the thread.
  for (const name of ["A wren", "A robin"]) {
    await say(
      page,
      `fixture:tool generate ${JSON.stringify({ prompt: unique(name), models: ["fixture-image"] })}`,
    );
  }
  await expect(tiles).toHaveCount(2);
  const slow = (name: string) =>
    say(
      page,
      `fixture:tool generate ${JSON.stringify({ prompt: `fixture:slow ${unique(name)}`, models: ["fixture-image"] })}`,
    );
  await slow("A heron wading");
  await expect(going).toHaveCount(1);
  await expect(tiles).toHaveCount(3, { timeout: 15_000 });
  await expect(going).toHaveCount(0);

  // Left and returned to once the job's own cached entry has gone, the card still shows how the
  // run ended.
  await page.clock.fastForward("06:00");
  await page.locator('a[href="/images"]').first().click();
  await expect(log(page)).toHaveCount(0);
  await page.goBack();
  await expect(tiles).toHaveCount(3);
  await expect(going).toHaveCount(0);

  // A thread opened while a run is going follows it too.
  await slow("A heron landing");
  await expect(going).toHaveCount(1);
  await page.reload();
  // It opens at its newest messages, the run's card last among them.
  const last = log(page).locator("div.rounded-lg.border").last();
  await expect(last.locator("a[data-id]")).toHaveCount(1, { timeout: 15_000 });
  await expect(going).toHaveCount(0);
});

test("A call's titles name its results and keep them in its one run @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Subjects");
  await openChat(page, { id, title });
  const call = {
    prompts: [unique("A heron at dawn"), unique("A copper kettle")],
    title: "Still Mornings",
    titles: ["Heron", "Kettle"],
    models: ["fixture-image"],
    count: 1,
  };
  await say(page, `fixture:tool generate ${JSON.stringify(call)}`);
  await expect(log(page).locator(`a[data-id]${shown}`)).toHaveCount(2);
  await expect(log(page).getByRole("heading", { name: /· 1 Image$/ })).toHaveCount(0);
  const sets = await request.get(`/api/sets?origin=chat&origin-ref=${id}`);
  const { items } = (await sets.json()) as { items: { title: string; members: number }[] };
  expect(items.map((s) => [s.title, s.members])).toEqual([["Still Mornings", 2]]);
});

test("A question's choices fill the chat box without submitting, and stay gone once sent @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Question");
  await openChat(page, { id, title });
  await say(
    page,
    `fixture:tool ask ${JSON.stringify({ question: "Which shape?", choices: ["Square", "Portrait"] })}`,
  );
  await expect(log(page).getByText("Which shape?", { exact: true })).toBeVisible();
  await log(page).getByRole("button", { name: "Portrait", exact: true }).click();
  // Tapping a pill puts it in the input box without sending yet.
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toHaveValue("Portrait");
  await expect(log(page).getByRole("button", { name: "Square", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Send" }).click();
  // Once sent, the pick shows as the person's message and the choices go.
  await expect(log(page).getByText("Portrait", { exact: true })).toBeVisible();
  await expect(log(page).getByRole("button", { name: "Square", exact: true })).toBeHidden();
  // A phone's layout builds the chat anew, whose box stays empty.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByRole("button", { name: "Chat", exact: true })).toBeVisible();
  await expect(log(page).getByText("Portrait", { exact: true })).toBeVisible();
  await expect(box).toHaveValue("");
});

test("A reply's plan shows as its steps, ticked as done @shared", async ({ page, request }) => {
  const { id, title } = await createChat(request, "Plan");
  await openChat(page, { id, title });
  const steps = [
    { step: "Write the prompts", done: true },
    { step: "Queue the pictures", done: false },
  ];
  await say(page, `fixture:tool plan ${JSON.stringify({ steps })}`);
  const list = log(page).getByRole("listitem");
  await expect(list).toHaveText(["Write the prompts", "Queue the pictures"]);
});

test("A prompt Chat writes suggests LoRAs that suit it, and one opens the prompt with it @shared", async ({
  page,
  request,
  seeded,
}) => {
  await withLoras(page, seeded);
  const asked: { action?: string; prompt?: string }[] = [];
  await page.route("**/api/assistant", (route) => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({
      json: { action: "loras", loras: [{ name: "ink-wash", strength: 0.5, reason: "Suits ink." }] },
    });
  });
  const { id, title } = await createChat(request, "Suggests");
  await openChat(page, { id, title });
  await say(
    page,
    `fixture:tool rewrite_prompt ${JSON.stringify({ prompt: "a heron in ink", generation_model: "fixture-image" })}`,
  );
  const suggestions = log(page).getByRole("group", { name: "Prompt Suggestions", exact: true });
  await expect(suggestions).toBeVisible();
  expect(asked.map((a) => a.action)).toEqual(["loras"]);
  await suggestions.getByRole("button", { name: /^Ink Wash/ }).click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    asked[0]!.prompt!,
  );
  await page
    .getByRole("group", { name: "Generation Inputs", exact: true })
    .getByRole("button", { name: /^LoRAs/ })
    .click();
  const chosen = page.getByRole("list", { name: "LoRA Stack", exact: true });
  await expect(chosen.getByRole("listitem")).toHaveCount(1);
  await expect(chosen).toContainText("Ink Wash");
  await expect(chosen.getByRole("textbox", { name: "Strength", exact: true })).toHaveValue("0.50");
});

test("A call's card keeps its whole name, and cuts what it was about", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Names");
  await openChat(page, { id, title });
  const call = {
    prompt: "a heron in ink",
    generation_model: "fixture-image",
    variations: 2,
    vary: "the weather, the hour, the season and where the heron stands",
  };
  await say(page, `fixture:tool rewrite_prompt ${JSON.stringify(call)}`);
  const heading = log(page).locator("summary").filter({ hasText: "2 Versions" });
  const name = heading.getByText("Rewrite Prompt", { exact: true });
  await expect(name).toBeVisible();
  const cut = (el: Element) => el.scrollWidth > el.clientWidth;
  expect(await name.evaluate(cut)).toBe(false);
  // A phone has no room for all of it.
  if (page.viewportSize()!.width < 500)
    expect(await heading.getByTitle(/^the weather/).evaluate(cut)).toBe(true);
  expect(await heading.evaluate(cut)).toBe(false);
});
