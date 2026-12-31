import type { APIRequestContext, Page } from "@playwright/test";

import { expect, isPhone, test, unique } from "./fixtures";
import { closeViewer, shown, swipe, viewerReady } from "./helpers";
import {
  answered,
  chatWithReply,
  createChat,
  log,
  messageBox,
  openChat,
  say,
  send,
  toTop,
  withActions,
} from "./helpers-chat";

const thread = (request: APIRequestContext, id: string) =>
  request
    .get(`/api/plugins/chat/conversations/${id}`)
    .then(
      (response) =>
        response.json() as Promise<{ messages: { id: number; role: string; content?: string }[] }>,
    );

/** Opens a new chat, sends `reply` for the fake model to give back and waits for it to show. */
async function reply(page: Page, request: APIRequestContext, text: string) {
  const { id, title } = await createChat(request, "Markdown");
  await openChat(page, { id, title });
  await say(page, `fixture:reply ${text}`);
  // The saved reply replaces the one streamed in, so wait for it before acting on it.
  await expect(log(page).locator("[data-message]")).toHaveCount(2);
  await expect(log(page)).not.toHaveAttribute("aria-busy", "true");
  return log(page);
}

test("A reply's Markdown shows formatted, with highlighted code and maths", async ({
  page,
  request,
}) => {
  const long = `const line = "${"wide ".repeat(60)}";`;
  const messages = await reply(
    page,
    request,
    `## Plan\n\n- **First** step\n- Second step\n\n| Model | Steps |\n| - | - |\n| Krea | 8 |\n\nSo $x^2$ grows.\n\n$$\nE = mc^2\n$$\n\n\`\`\`ts\n${long}\n\`\`\``,
  );
  await expect(messages.getByRole("heading", { name: "Plan", exact: true })).toBeVisible();
  await expect(messages.getByRole("listitem")).toHaveCount(2);
  await expect
    .poll(() =>
      messages
        .getByText("First", { exact: true })
        .evaluate((element) => Number(getComputedStyle(element).fontWeight)),
    )
    .toBeGreaterThan(500);
  await expect(messages.getByRole("cell", { name: "Krea", exact: true })).toBeVisible();
  await expect(messages.locator(".katex")).toHaveCount(2);
  await expect(messages.locator("[data-message]").last().getByText("$")).toHaveCount(0);
  // The code is highlighted and scrolls within its block rather than widening the page.
  await expect(messages.locator("pre .hljs-keyword").first()).toHaveText("const");
  expect(await messages.locator("pre").evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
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
  // Browsers under test refuse the clipboard without a grant, which WebKit can't be given.
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} } }),
  );
  const { id, title } = await createChat(request, "Edits");
  await openChat(page, { id, title });
  await say(page, "fixture:reply First answer.");
  const answer = await withActions(page, "First answer.");
  const regenerate = answer.getByRole("button", { name: "Regenerate", exact: true });
  await expect(regenerate).toBeVisible();

  await answer.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(answer.getByRole("button", { name: "Copied", exact: true })).toBeVisible();

  const before = (await thread(request, id)).messages.at(-1)!.id;
  await regenerate.click();
  await expect
    .poll(async () => (await thread(request, id)).messages.at(-1)!.id)
    .toBeGreaterThan(before);
  await expect(log(page).getByText("First answer.", { exact: true })).toHaveCount(1);

  const asked = await withActions(page, "fixture:reply First answer.");
  await asked.getByRole("button", { name: "Edit", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Edit Message", exact: true })
    .fill("fixture:reply Second answer.");
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await expect(log(page).getByText("Second answer.", { exact: true })).toBeVisible();
  await expect(log(page).getByText("First answer.", { exact: true })).toHaveCount(0);
});

test("A reply shows an administrator its model and length, and keeps them after a reload @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Stats");
  await openChat(page, { id, title });
  await say(page, "fixture:reply Four words of reply.");
  const stats = log(page).locator("dl", { hasText: /Tokens\s*4/ });
  await expect(stats).toBeVisible();
  await page.reload();
  await expect(stats).toBeVisible();
});

test("Fork Chat Here opens a new chat with the messages up to that reply", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Forking");
  await openChat(page, { id, title });
  await say(page, "fixture:reply First answer.");
  await answered(page, "First answer.");
  await say(page, "fixture:reply Second answer.");
  await answered(page, "Second answer.");

  await (
    await withActions(page, "First answer.")
  )
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Fork Chat Here", exact: true }).click();
  await expect(page.getByRole("heading", { name: `${title} (fork)`, exact: true })).toBeVisible();
  await expect(log(page).getByText("First answer.", { exact: true })).toBeVisible();
  await expect(log(page).getByText("Second answer.", { exact: true })).toHaveCount(0);
});

test("An earlier reply regenerates with a chosen model, and deleting it restores the earlier one", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Retrying");
  await openChat(page, { id, title });
  const messages = log(page);
  await say(page, "fixture:reply First answer.");
  await answered(page, "First answer.");
  await say(page, "fixture:reply Second answer.");
  await answered(page, "Second answer.");

  await (
    await withActions(page, "First answer.")
  )
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Regenerate With…", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Regenerate With", exact: true });
  await picker.getByRole("textbox", { name: "Search Models" }).fill("Fixture");
  await picker.getByRole("button", { name: "Fixture Chat", exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(log(page).getByText("Second answer.", { exact: true })).toHaveCount(0);
  await expect(log(page).getByText("First answer.", { exact: true })).toHaveCount(1);

  await (
    await withActions(page, "First answer.")
  )
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete Message", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  // The earlier version takes its place, with the turn that followed it.
  await expect(log(page).getByText("Second answer.", { exact: true })).toBeVisible();
  await expect(log(page).getByText("First answer.", { exact: true })).toHaveCount(1);
  await expect(messages.getByRole("group", { name: "Versions", exact: true })).toHaveCount(0);
});

test("Newest shows once the thread is scrolled up, hides while it scrolls, and jumps back to the end", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Scrolling");
  await openChat(page, { id, title });
  const lines = Array.from({ length: 60 }, (_, line) => `Line ${line + 1} of a long answer.`);
  await say(page, `fixture:reply ${lines.join("\n\n")}`);
  const newest = log(page).getByText("Line 60 of a long answer.", { exact: true });
  await expect(newest).toBeInViewport();
  const jump = page.getByRole("button", { name: "Newest", exact: true });
  await expect(jump).toBeHidden();

  // A little way up it would only cover the end being read, so it waits.
  await log(page).evaluate((element) => {
    const pane = element.closest<HTMLElement>(".pane")!;
    const scroller =
      getComputedStyle(pane).overflowY === "visible" ? document.scrollingElement! : pane;
    scroller.scrollTop -= 150;
  });
  await expect(jump).toBeHidden();

  await toTop(page);
  await expect(jump).toBeVisible();
  // Scrolling puts it away until the scroll stops.
  await page.evaluate(
    () =>
      new Promise<void>((gone) => {
        const shows = () =>
          [...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Newest");
        new MutationObserver((_, watch) => {
          if (shows()) return;
          watch.disconnect();
          gone();
        }).observe(document.body, { childList: true, subtree: true });
        dispatchEvent(new Event("scroll"));
      }),
  );
  await expect(jump).toBeVisible();
  await jump.click();
  await expect(newest).toBeInViewport();
  await expect(jump).toBeHidden();
});

test("Chat keeps the newest reply in view across sends with a growing message box", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Following");
  await openChat(page, { id, title });
  for (const turn of [1, 2, 3, 4]) {
    // A long message grows the field, and its reply is long too.
    const lines = Array.from({ length: 12 }, (_, line) => `Line ${turn}.${line + 1}`);
    await say(page, `fixture:reply ${lines.join("\n")}\n\nReply ${turn} end.`);
    await expect(log(page).getByText(`Reply ${turn} end.`, { exact: true })).toBeInViewport();
  }
  await expect(page.getByRole("button", { name: "Newest", exact: true })).toBeHidden();
});

test("A message shows before Studio answers, and goes with its text put back when refused @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Sending");
  await openChat(page, chat);
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  const path = `**/api/plugins/chat/conversations/${chat.id}/messages`;
  await page.route(path, async (route) => {
    await held;
    await route.fulfill({ status: 400, json: { error: "Refused for now" } });
  });
  await say(page, "fixture:reply Arrived.");
  const sent = log(page).getByText("fixture:reply Arrived.", { exact: true });
  await expect(sent).toBeVisible();
  await expect(log(page).getByText("Replying…", { exact: true })).toBeVisible();
  answer();
  await expect(page.getByText("Refused for now", { exact: true })).toBeVisible();
  await expect(sent).toHaveCount(0);
  await expect(messageBox(page)).toHaveValue("fixture:reply Arrived.");
  // Sent again, it shows once, before and after it is saved.
  await page.unroute(path);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(sent).toHaveCount(1);
  await answered(page, "Arrived.");
  await expect(sent).toHaveCount(1);
});

test("A long chat opens on its newest messages and reads earlier ones on the way up", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Paged");
  const path = `/api/plugins/chat/conversations/${chat.id}`;
  const lines = Array.from({ length: 30 }, (_, line) => `Line ${line + 1}.`).join("\n\n");
  for (const turn of [1, 2, 3]) {
    await request.post(`${path}/messages`, {
      data: { content: `fixture:reply Start of ${turn}.\n\n${lines}` },
    });
    await expect
      .poll(async () => (await (await request.get(path)).json()).messages.length)
      .toBe(turn * 2);
  }
  // Studio pages a hundred messages at a time; here each turn is a page.
  const asked: string[] = [];
  await page.route(new RegExp(`${path}\\?before=`), async (route) => {
    const before = new URL(route.request().url()).searchParams.get("before")!;
    asked.push(before);
    const thread = await (await request.get(path)).json();
    const older = (thread.messages as { id: number }[]).filter(
      (m) => before === "0" || m.id < Number(before),
    );
    const messages = older.slice(-2);
    await route.fulfill({
      json: { ...thread, messages, nextBefore: older.length > 2 ? messages[0]!.id : undefined },
    });
  });
  await openChat(page, chat);
  await expect(log(page).getByText("Start of 3.", { exact: true })).toBeAttached();
  await expect(log(page).getByText("Line 30.", { exact: true }).last()).toBeInViewport();
  await expect
    .poll(async () => {
      await toTop(page);
      return log(page).getByText("Start of 1.", { exact: true }).count();
    })
    .toBe(1);
  expect(asked[0]).toBe("0");
  // The newest are read again if the last turn was still ending as the page opened; each page
  // before them is read once.
  const earlier = asked.filter((before) => before !== "0");
  expect(earlier).toHaveLength(2);
  expect(new Set(earlier).size).toBe(2);
});

test("A running reply stops and keeps what it had, marked Stopped", async ({ page, request }) => {
  const { id, title } = await createChat(request, "Stopping");
  await openChat(page, { id, title });
  await say(page, "fixture:hold Partial");
  await expect(log(page).getByText("Partial", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(
    (await withActions(page, "Partial")).getByRole("button", { name: "Regenerate", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(log(page).getByText(/^(Partial|Stopped)$/)).toHaveCount(2);
});

test("A chat whose model is gone answers on an available one", async ({ page, request }) => {
  const { id, title } = await createChat(request, "Imported");
  // An imported chat can name a model Radiance no longer lists, which the fake Radiance can't.
  await page.route(new RegExp(`/api/plugins/chat/conversations/${id}(\\?.*)?$`), async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const body = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...body, conversation: { ...body.conversation, model: "gone-chat" } },
    });
  });
  await openChat(page, { id, title });
  await expect(page.getByRole("button", { name: "Fixture Chat", exact: true })).toBeVisible();
  await messageBox(page).fill("fixture:reply Still here.");
  const sent = page.waitForRequest(`**/api/plugins/chat/conversations/${id}/messages`);
  await send(page).click();
  expect((await sent).postDataJSON()).toMatchObject({ model: "fixture-chat" });
  await expect(log(page).getByText("Still here.", { exact: true })).toBeVisible();
});

test("A reply streams in as it arrives, and each tool call shows as one card, however many run at once", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Streaming");
  await openChat(page, { id, title });
  const messages = log(page);

  // The fake holds this reply open, so the text shows while it still runs.
  await say(page, "fixture:hold Arriving now");
  await expect(messages.getByText("Arriving now", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(send(page)).toBeVisible();

  // A call's runs share its card and grid.
  const prompts = [unique("A lighthouse at dusk"), unique("A red bicycle on a pier")];
  await say(page, `fixture:tool generate ${JSON.stringify({ prompts })}`);
  await expect(messages.getByText("Generated 2 Images", { exact: true })).toHaveCount(1);
  await expect(messages.locator(`a[data-id]${shown}`)).toHaveCount(2);

  // Ten calls at once stream under indices past any small limit.
  await say(page, `fixture:tools 10 search {"query":"fixture"}`);
  await expect(messages.getByText("A deterministic Studio fixture reply.").last()).toBeVisible();
  // Calls of one tool in a row fold into one line with their count, which opens to each.
  await expect(messages.getByText("Search Gallery", { exact: true })).toHaveCount(1);
  await messages.getByText("×10", { exact: true }).click();
  await expect(messages.getByText("Search Gallery", { exact: true })).toHaveCount(11);
});

test("A reply that ends early keeps its text, says why and offers Retry", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Cut Short");
  await openChat(page, { id, title });
  await say(page, "fixture:cut Half a thought");
  await expect(log(page).getByText("Half a thought", { exact: true })).toBeVisible();
  await expect(log(page).getByText("Radiance stopped this reply", { exact: true })).toBeVisible();
  await log(page).getByRole("alert").getByRole("button", { name: "Retry", exact: true }).click();
});

test("A reply's reasoning shows under Thinking while the model thinks", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Thinking");
  await openChat(page, { id, title });
  await say(page, "fixture:think Weighing the light.");
  const thinking = page.getByText("Thinking…", { exact: true });
  await expect(thinking).toBeVisible();
  await expect(page.getByText("Weighing the light.", { exact: true })).toBeHidden();
  await thinking.click();
  const body = page.getByText("Weighing the light.", { exact: true });
  await expect(body).toBeVisible();
  // Selecting its words keeps it open, as does the tap that lets them go; a tap folds it.
  await body.selectText();
  await body.click();
  await expect(body).toBeVisible();
  await expect(log(page).getByRole("button", { name: "Copy", exact: true }).first()).toBeVisible();
  await body.click();
  await expect(body).toBeHidden();

  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(send(page)).toBeVisible();
});

test("A viewer open on a chat's result pages on to results that finish later", async ({
  browserName,
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Arriving");
  await openChat(page, { id, title });
  const waits = `fixture:wait ${unique("A second kite")}`;
  const prompts = [unique("A first kite"), waits];
  await say(page, `fixture:tool generate ${JSON.stringify({ prompts })}`);
  await log(page).locator(`a[data-id]${shown}`).first().click();
  const viewer = page.getByRole("dialog", { name: "Viewer", exact: true });
  await expect(viewer).toBeVisible();
  const first = new URL(page.url()).pathname;
  // Before the second finishes, the first is the whole list.
  const place = page.getByRole("status", { name: "Current Result", exact: true });
  await expect(place).toHaveCount(0);
  await request.post(`${process.env.RADIANCE_URL}/fixture/release`, { data: waits });
  await expect(place).toHaveText("1 / 2");
  expect(new URL(page.url()).pathname).toBe(first);
  await viewerReady(page);
  // Chromium phones swipe through touch input; WebKit's can't here, so it uses the arrow key. The
  // place counts the second before its slide has joined, so the step is tried until it pages; with
  // two results, a step too many stays on the last.
  await expect(async () => {
    if (isPhone(page) && browserName === "chromium")
      await swipe(page, true, page.viewportSize()!.height / 2);
    else if (isPhone(page)) await page.keyboard.press("ArrowRight");
    else await viewer.locator(".pswp__button--arrow--next").click();
    await expect(place).toHaveText("2 / 2", { timeout: 1000 });
  }).toPass();
  // Escape closes desktop's details panel before the viewer.
  await closeViewer(page, `/chat/${id}`);
});

test("The message box stays put while the thread scrolls", async ({ page, request }) => {
  const chat = await createChat(request, "Still Box");
  for (let i = 0; i < 4; i++) {
    await request.post(`/api/plugins/chat/conversations/${chat.id}/messages`, {
      data: { content: `fixture:reply ${`A long line about a quiet harbour ${i}. `.repeat(120)}` },
    });
    await expect
      .poll(async () => {
        const thread = await request.get(`/api/plugins/chat/conversations/${chat.id}`);
        return ((await thread.json()) as { messages: unknown[] }).messages.length;
      })
      .toBe(2 * (i + 1));
  }
  await openChat(page, chat);
  await expect(log(page).locator("[data-message]").last()).toBeVisible();
  // Every place the box had, frame by frame, up through the thread and back past its end.
  const places = await messageBox(page).evaluate(async (field) => {
    const seen = new Set<string>();
    const pane = field.closest("form")!.closest(".composer-dock")!.parentElement!;
    const inner = [...pane.querySelectorAll<HTMLElement>(".pane")].find(
      (p) => getComputedStyle(p).overflowY === "auto",
    );
    const scroller = inner ?? document.scrollingElement!;
    for (const by of [...Array<number>(60).fill(-60), ...Array<number>(70).fill(60)]) {
      scroller.scrollBy(0, by);
      await new Promise((r) => requestAnimationFrame(r));
      const { top, height } = field.getBoundingClientRect();
      seen.add(`${Math.round(top)} ${Math.round(height)}`);
    }
    return [...seen];
  });
  expect(places).toHaveLength(1);
});

test("A reload partway up a chat comes back to the message being read, and at its end to its end", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Reading");
  await openChat(page, { id, title });
  for (const turn of [1, 2, 3, 4]) {
    const lines = Array.from({ length: 30 }, (_, line) => `Line ${turn}.${line + 1}`);
    await say(page, `fixture:reply ${lines.join("\n\n")}\n\nReply ${turn} end.`);
    await expect(log(page).getByText(`Reply ${turn} end.`, { exact: true })).toBeInViewport();
  }
  const newest = log(page).getByText("Reply 4 end.", { exact: true });
  await page.reload();
  await expect(newest).toBeInViewport();

  const read = log(page).getByText("Line 2.15", { exact: true });
  await read.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(page.getByRole("button", { name: "Newest", exact: true })).toBeVisible();
  const place = () => read.evaluate((el) => el.getBoundingClientRect().top);
  const before = await place();
  await page.reload();
  await expect(read).toBeInViewport();
  await expect.poll(async () => Math.abs((await place()) - before)).toBeLessThan(3);
});

test("Going back to a chat left partway up comes back to the message being read, unless more has come", async ({
  page,
  request,
}) => {
  const other = await chatWithReply(request, "Elsewhere", "Over here.");
  const chat = await createChat(request, "Left Partway");
  await openChat(page, chat);
  for (const turn of [1, 2, 3, 4]) {
    const lines = Array.from({ length: 30 }, (_, line) => `Line ${turn}.${line + 1}`);
    await say(page, `fixture:reply ${lines.join("\n\n")}\n\nReply ${turn} end.`);
    await expect(log(page).getByText(`Reply ${turn} end.`, { exact: true })).toBeInViewport();
  }
  const read = log(page).getByText("Line 2.15", { exact: true });
  await read.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(page.getByRole("button", { name: "Newest", exact: true })).toBeVisible();
  const place = () => read.evaluate((el) => el.getBoundingClientRect().top);
  const before = await place();
  const go = async ({ title }: { title: string }) => {
    // A phone's list is a page of its own.
    if (isPhone(page)) await page.getByRole("button", { name: "Chats", exact: true }).click();
    await page.getByRole("link", { name: new RegExp(`^${title} `) }).click();
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  };
  await go(other);
  await expect(log(page).getByText("Over here.", { exact: true })).toBeInViewport();
  await go(chat);
  await expect(read).toBeInViewport();
  await expect.poll(async () => Math.abs((await place()) - before)).toBeLessThan(3);
  await go(other);
  await request.post(`/api/plugins/chat/conversations/${chat.id}/messages`, {
    data: { content: "fixture:reply More since." },
  });
  await expect
    .poll(async () => {
      const thread = await request.get(`/api/plugins/chat/conversations/${chat.id}`);
      return ((await thread.json()) as { messages: { content?: string }[] }).messages.at(-1)
        ?.content;
    })
    .toBe("More since.");
  await go(chat);
  await expect(log(page).getByText("More since.", { exact: true })).toBeInViewport();
});
