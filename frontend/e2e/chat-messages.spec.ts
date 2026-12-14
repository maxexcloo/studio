import type { APIRequestContext, Page } from "@playwright/test";

import { expect, isPhone, test, unique } from "./fixtures";
import { createChat, log, messageBox, openChat, say, send } from "./helpers-chat";

const thread = (request: APIRequestContext, id: string) =>
  request
    .get(`/api/plugins/chat/conversations/${id}`)
    .then(
      (response) =>
        response.json() as Promise<{ messages: { id: number; role: string; content?: string }[] }>,
    );

/** Opens a new chat, sends `reply` for the fake model to give back and waits for it to show. */
async function reply(page: Page, request: APIRequestContext, text: string) {
  const { title } = await createChat(request, "Markdown");
  await openChat(page, title);
  await say(page, `fixture:reply ${text}`);
  // The saved reply replaces the one streamed in, so wait for it before acting on it.
  await expect(log(page).getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();
  return log(page);
}

test("A reply's Markdown shows formatted", async ({ page, request }) => {
  const messages = await reply(
    page,
    request,
    "## Plan\n\n- **First** step\n- Second step\n\n| Model | Steps |\n| - | - |\n| Krea | 8 |\n\n```sh\nmise run build\n```",
  );
  await expect(messages.getByRole("listitem")).toHaveCount(2);
  await expect
    .poll(() =>
      messages
        .getByText("First", { exact: true })
        .evaluate((element) => Number(getComputedStyle(element).fontWeight)),
    )
    .toBeGreaterThan(500);
  await expect(messages.getByRole("cell", { name: "Krea", exact: true })).toBeVisible();
  await expect(messages.getByText("mise run build", { exact: true })).toBeVisible();
});

// Parity gap: a Markdown heading renders as a styled paragraph, not a heading.
test.fixme("A reply's headings are headings", async ({ page, request }) => {
  const messages = await reply(page, request, "## Plan\n\nText");
  await expect(messages.getByRole("heading", { name: "Plan", exact: true })).toBeVisible();
});

test("A reply's code block copies with its Copy Code @shared", async ({
  context,
  page,
  request,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const messages = await reply(page, request, "```sh\nmise run build\n```");
  await messages.getByRole("button", { name: "Copy Code", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("mise run build");
});

test("A chat's messages copy, regenerate and edit", async ({ page, request }) => {
  const { id, title } = await createChat(request, "Edits");
  await openChat(page, title);
  await say(page, "fixture:reply First answer.");
  const messages = log(page);
  const regenerate = messages.getByRole("button", { name: "Regenerate", exact: true });
  await expect(regenerate).toBeVisible();

  await messages.getByRole("button", { name: "Copy", exact: true }).last().click();
  await expect(messages.getByRole("button", { name: "Copied", exact: true })).toBeVisible();

  const before = (await thread(request, id)).messages.at(-1)!.id;
  await regenerate.click();
  await expect
    .poll(async () => (await thread(request, id)).messages.at(-1)!.id)
    .toBeGreaterThan(before);
  await expect(page.getByText("First answer.", { exact: true })).toHaveCount(1);

  await messages.getByRole("button", { name: "Edit", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Edit Message", exact: true })
    .fill("fixture:reply Second answer.");
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await expect(page.getByText("Second answer.", { exact: true })).toBeVisible();
  await expect(page.getByText("First answer.", { exact: true })).toHaveCount(0);
});

test("A reply shows its model and length, and keeps them after a reload @shared", async ({
  page,
  request,
}) => {
  const { title } = await createChat(request, "Stats");
  await openChat(page, title);
  await say(page, "fixture:reply Four words of reply.");
  const stats = log(page).getByText(/^Fixture Chat · .*4 tokens/);
  await expect(stats).toBeVisible();
  await page.reload();
  await expect(stats).toBeVisible();
});

test("Fork Chat Here opens a new chat with the messages up to that reply", async ({
  page,
  request,
}) => {
  const { title } = await createChat(request, "Forking");
  await openChat(page, title);
  await say(page, "fixture:reply First answer.");
  await expect(log(page).getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();
  await say(page, "fixture:reply Second answer.");
  await expect(page.getByText("Second answer.", { exact: true })).toBeVisible();

  // Each message has a menu: the first message's, then its reply's.
  await log(page).getByRole("button", { name: "More", exact: true }).nth(1).click();
  await page.getByRole("menuitem", { name: "Fork Chat Here", exact: true }).click();
  await expect(page.getByRole("heading", { name: `${title} (fork)`, exact: true })).toBeVisible();
  await expect(log(page).getByText("First answer.", { exact: true })).toBeVisible();
  await expect(log(page).getByText("Second answer.", { exact: true })).toHaveCount(0);
});

test("An earlier reply regenerates with a chosen model, and a reply deletes", async ({
  page,
  request,
}) => {
  const { title } = await createChat(request, "Retrying");
  await openChat(page, title);
  const messages = log(page);
  await say(page, "fixture:reply First answer.");
  await expect(messages.getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();
  await say(page, "fixture:reply Second answer.");
  await expect(page.getByText("Second answer.", { exact: true })).toBeVisible();

  await messages.getByRole("button", { name: "More", exact: true }).nth(1).click();
  await page.getByRole("menuitem", { name: "Regenerate With", exact: true }).click();
  // Phones tap: a mouse jumping right from the trigger into a submenu flipped to its left reads to
  // Kobalte as leaving the menu, which closes the submenu.
  const model = page.getByRole("menuitem", { name: "Fixture Chat", exact: true });
  await (isPhone(page) ? model.tap() : model.click());
  await expect(page.getByText("Second answer.", { exact: true })).toHaveCount(0);
  await expect(messages.getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();
  await expect(page.getByText("First answer.", { exact: true })).toHaveCount(1);

  await messages.getByRole("button", { name: "More", exact: true }).last().click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete Message", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByText("First answer.", { exact: true })).toHaveCount(0);
  await expect(messages.getByText("fixture:reply First answer.", { exact: true })).toBeVisible();
});

test("Scroll to Newest shows once the thread is scrolled up, and jumps back to the end", async ({
  page,
  request,
}) => {
  const { title } = await createChat(request, "Scrolling");
  await openChat(page, title);
  const lines = Array.from({ length: 60 }, (_, line) => `Line ${line + 1} of a long answer.`);
  await say(page, `fixture:reply ${lines.join("\n\n")}`);
  const newest = log(page).getByText("Line 60 of a long answer.", { exact: true });
  await expect(newest).toBeInViewport();
  const jump = page.getByRole("button", { name: "Scroll to Newest", exact: true });
  await expect(jump).toBeHidden();

  await log(page).evaluate((element) => {
    element.closest(".overflow-y-auto")!.scrollTop = 0;
  });
  await expect(jump).toBeVisible();
  await jump.click();
  await expect(newest).toBeInViewport();
  await expect(jump).toBeHidden();
});

test("Chat keeps the newest reply in view across sends with a growing message box", async ({
  page,
  request,
}) => {
  const { title } = await createChat(request, "Following");
  await openChat(page, title);
  for (const turn of [1, 2, 3, 4]) {
    // A long message grows the field, and its reply is long too.
    const lines = Array.from({ length: 12 }, (_, line) => `Line ${turn}.${line + 1}`);
    await say(page, `fixture:reply ${lines.join("\n")}\n\nReply ${turn} end.`);
    await expect(log(page).getByText(`Reply ${turn} end.`, { exact: true })).toBeInViewport();
  }
  await expect(page.getByRole("button", { name: "Scroll to Newest", exact: true })).toBeHidden();
});

test("A running reply stops and keeps what it had", async ({ page, request }) => {
  const { title } = await createChat(request, "Stopping");
  await openChat(page, title);
  await say(page, "fixture:hold Partial");
  await expect(page.getByText("Partial", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden();
  await expect(log(page).getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();
  await expect(page.getByText("Partial", { exact: true })).toBeVisible();
});

test("On a phone, the newest reply's actions stay in reach after typing", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Phones type with the keyboard over the thread.");
  const { title } = await createChat(request, "Long Reply");
  await openChat(page, title);
  const lines = Array.from({ length: 30 }, (_, line) => `Line ${line + 1} of a long answer.`);
  await say(page, `fixture:reply ${lines.join("\n")}`);
  const messages = log(page);
  await expect(messages.getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();
  const copy = messages.getByRole("button", { name: "Copy", exact: true }).last();
  await copy.tap();
  await expect(messages.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
});

test("A chat whose model is gone answers on an available one", async ({ page, request }) => {
  const { id, title } = await createChat(request, "Imported");
  // An imported chat can name a model Radiance no longer lists, which the fake Radiance can't.
  await page.route(`**/api/plugins/chat/conversations/${id}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const body = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...body, conversation: { ...body.conversation, model: "gone-chat" } },
    });
  });
  await openChat(page, title);
  await expect(page.getByRole("button", { name: "Fixture Chat", exact: true })).toBeVisible();
  await messageBox(page).fill("fixture:reply Still here.");
  const sent = page.waitForRequest(`**/api/plugins/chat/conversations/${id}/messages`);
  await send(page).click();
  expect((await sent).postDataJSON()).toMatchObject({ model: "fixture-chat" });
  await expect(page.getByText("Still here.", { exact: true })).toBeVisible();
});

test("A reply streams in as it arrives, and its tool calls show as cards, however many run at once", async ({
  page,
  request,
}) => {
  const { title } = await createChat(request, "Streaming");
  await openChat(page, title);
  const messages = log(page);

  // The fake holds this reply open, so the text shows while it still runs.
  await say(page, "fixture:hold Arriving now");
  await expect(messages.getByText("Arriving now", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(send(page)).toBeVisible();

  const prompt = unique("A lighthouse at dusk");
  // Each queued run gets its own card.
  const prompts = [prompt, `${prompt} again`];
  await say(
    page,
    `fixture:tool generate ${JSON.stringify({ prompts, models: ["fixture-image"] })}`,
  );
  await expect(messages.getByText("Generate", { exact: true })).toHaveCount(2);
  await expect(messages.locator('[role="button"][data-id]')).toHaveCount(2);

  // Ten calls at once stream under indices past any small limit.
  await say(page, `fixture:tools 10 search {"query":"fixture"}`);
  await expect(messages.getByText("Search Gallery", { exact: true })).toHaveCount(10);
  await expect(messages.getByText("A deterministic Studio fixture reply.").last()).toBeVisible();
});

// Parity gap: a reply that ends early shows no "Radiance stopped this reply" note and no Retry.
test.fixme("A reply that ends early keeps its text, says why and offers Retry", async ({
  page,
  request,
}) => {
  const { title } = await createChat(request, "Cut Short");
  await openChat(page, title);
  await say(page, "fixture:cut Half a thought");
  await expect(log(page).getByText("Half a thought", { exact: true })).toBeVisible();
  await expect(log(page).getByText("Radiance stopped this reply", { exact: true })).toBeVisible();
  await log(page).getByRole("button", { name: "Retry", exact: true }).click();
});

test("A reply's reasoning shows under Thinking while the model thinks", async ({
  page,
  request,
}) => {
  const { title } = await createChat(request, "Thinking");
  await openChat(page, title);
  await say(page, "fixture:think Weighing the light.");
  const thinking = page.getByText("Thinking…", { exact: true });
  await expect(thinking).toBeVisible();
  await expect(page.getByText("Weighing the light.", { exact: true })).toBeHidden();
  await thinking.click();
  await expect(page.getByText("Weighing the light.", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(send(page)).toBeVisible();
});
