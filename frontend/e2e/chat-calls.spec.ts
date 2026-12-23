import { expect, test, unique } from "./fixtures";
import { pick, viewerAction, viewerReady } from "./helpers";
import { createChat, log, openChat, say } from "./helpers-chat";

test("A generation's card shows what it ran with, and Edit & Run queues a changed copy @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Calls");
  await openChat(page, { id, title });
  const prompt = unique("A heron at dawn");
  await say(page, `fixture:tool generate ${JSON.stringify({ prompt, models: ["fixture-image"] })}`);
  const tiles = log(page).locator("a[data-id]:not([inert] *)");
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
  const tile = log(page).locator("a[data-id]:not([inert] *)");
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
  await log(page)
    .getByRole("toolbar", { name: "Run Actions" })
    .getByRole("button", { name: "Stop", exact: true })
    .click();
  await expect(log(page).getByText("Stopped", { exact: true })).toBeVisible();
  await expect(log(page).getByRole("toolbar", { name: "Run Actions" })).toHaveCount(0);

  await say(
    page,
    `fixture:tool generate ${JSON.stringify({ prompt: unique("A heron at noon"), models: ["fixture-image"] })}`,
  );
  const tile = log(page).locator("a[data-id]:not([inert] *)");
  await expect(tile).toHaveCount(1);
  await expect(tile.getByRole("button", { name: "Like", exact: true })).toBeHidden();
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
  const tiles = log(page).locator("a[data-id]:not([inert] *)");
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
