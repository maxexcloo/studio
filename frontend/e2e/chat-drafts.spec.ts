import type { APIRequestContext, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import {
  answered,
  chatWithReply,
  createChat,
  log,
  messageBox,
  newChat,
  openChat,
  say,
} from "./helpers-chat";

test("A chat's unsent message follows the account to another browser @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Unsent");
  await openChat(page, chat);
  const saved = page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().endsWith(`/conversations/${chat.id}/draft`),
  );
  await messageBox(page).fill("Half a thought");
  await saved;
  // Another browser has none of this one's storage.
  await page.evaluate(() => localStorage.clear());
  await openChat(page, chat);
  await expect(messageBox(page)).toHaveValue("Half a thought");
});

test("Going back to a chat shows the newest text typed in it @shared", async ({
  page,
  request,
}) => {
  const first = await chatWithReply(request, "First", "One");
  const second = await chatWithReply(request, "Second", "Two");
  await request.put(`/api/plugins/chat/conversations/${first.id}/draft`, {
    data: { unsent: "Half" },
  });
  const go = async (chat: { title: string }) => {
    const chats = page.getByRole("navigation", { name: "Chats", exact: true });
    await chats.getByRole("link", { name: new RegExp(`^${chat.title} `) }).click();
    await expect(page.getByRole("heading", { name: chat.title, exact: true })).toBeVisible();
  };
  await openChat(page, first);
  await expect(messageBox(page)).toHaveValue("Half");
  await messageBox(page).fill("Half plus more");
  await go(second);
  await messageBox(page).fill("Something else");
  await go(first);
  await expect(messageBox(page)).toHaveValue("Half plus more");
});

test("Text the account couldn't take outlives a reload and is sent again @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Offline");
  const path = `/api/plugins/chat/conversations/${chat.id}`;
  await request.put(`${path}/draft`, { data: { unsent: "Older" } });
  await openChat(page, chat);
  await expect(messageBox(page)).toHaveValue("Older");
  await page.route(`**${path}/draft`, (route) => route.fulfill({ status: 400, json: {} }));
  const refused = page.waitForResponse((r) => r.url().endsWith(`${path}/draft`));
  await messageBox(page).fill("Older and newer");
  await refused;
  await openChat(page, chat);
  await expect(messageBox(page)).toHaveValue("Older and newer");
  await page.unroute(`**${path}/draft`);
  await openChat(page, chat);
  await expect(messageBox(page)).toHaveValue("Older and newer");
  await expect
    .poll(async () => (await (await request.get(path)).json()).conversation.unsent)
    .toBe("Older and newer");
});

test("A message that fails after moving to another chat waits in its own @shared", async ({
  page,
  request,
}) => {
  const first = await chatWithReply(request, "Fails", "One");
  const second = await chatWithReply(request, "Moved To", "Two");
  const go = async (chat: { title: string }) => {
    const chats = page.getByRole("navigation", { name: "Chats", exact: true });
    await chats.getByRole("link", { name: new RegExp(`^${chat.title} `) }).click();
    await expect(page.getByRole("heading", { name: chat.title, exact: true })).toBeVisible();
  };
  let fail = () => {};
  const moved = new Promise<void>((resolve) => (fail = resolve));
  await page.route(`**/api/plugins/chat/conversations/${first.id}/messages`, async (route) => {
    await moved;
    await route.fulfill({ status: 400, json: { error: "Refused for now" } });
  });
  await openChat(page, first);
  const sending = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith(`/conversations/${first.id}/messages`),
  );
  await say(page, "Meant for the first");
  await sending;
  await go(second);
  await messageBox(page).fill("Meant for the second");
  fail();
  await expect(page.getByText(/Refused for now/).first()).toBeVisible();
  await expect(messageBox(page)).toHaveValue("Meant for the second");
  await expect(log(page).getByText(/Refused for now/)).toBeHidden();
  await go(first);
  await expect(messageBox(page)).toHaveValue("Meant for the first");
});

test("A second New Chat starts without the first one's settings @shared", async ({ page }) => {
  await newChat(page);
  const settings = page.getByRole("button", { name: "Chat Settings", exact: true });
  const variety = page.getByRole("group", { name: "Variety", exact: true });
  await settings.click();
  await variety.getByRole("button", { name: /^High/ }).click();
  await say(page, "fixture:reply Set up.");
  await answered(page, "Set up.");
  await settings.click();
  await expect(variety.getByRole("button", { name: /^High/, pressed: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New Chat", exact: true }).last().click();
  await expect(page).toHaveURL(/\/chat\/new$/);
  await settings.click();
  await expect(variety.getByRole("button", { name: /^Medium/, pressed: true })).toBeVisible();
});

const saveElsewhere = (api: APIRequestContext, chat: { id: string }, unsent: string) =>
  api.put(`/api/plugins/chat/conversations/${chat.id}/draft`, { data: { unsent } });
const saved = (api: APIRequestContext, chat: { id: string }) => async () =>
  (await (await api.get(`/api/plugins/chat/conversations/${chat.id}`)).json()).conversation.unsent;
const toNewChat = async (page: Page) => {
  await page.getByRole("button", { name: "New Chat", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
};

test("Text typed as a chat is left is kept and saved while its read is @shared", async ({
  page,
  request,
}) => {
  // Held back, the event stream can't bring another spec's New Chat draft, which the account shares.
  await page.route(/\/api\/events/, () => {});
  const chat = await chatWithReply(request, "Left", "One");
  // Never answered, as over a slow connection.
  const reading = page.waitForRequest(/\/conversations\/[^/]+\/read$/);
  await page.route("**/api/plugins/chat/conversations/*/read", () => {});
  await openChat(page, chat);
  await expect(log(page).getByText("One", { exact: true })).toBeVisible();
  // Left before typing rests, so the text and the read are saved together.
  await messageBox(page).fill("Typed in the chat");
  await toNewChat(page);
  await reading;
  const kept = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().endsWith("/api/preferences"),
  );
  await messageBox(page).fill("Typed in New Chat");
  await kept;
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  await chats.getByRole("link", { name: new RegExp(`^${chat.title} `) }).click();
  await expect(page.getByRole("heading", { name: chat.title, exact: true })).toBeVisible();
  await expect(messageBox(page)).toHaveValue("Typed in the chat");
  await expect.poll(saved(request, chat)).toBe("Typed in the chat");
  await toNewChat(page);
  await expect(messageBox(page)).toHaveValue("Typed in New Chat");
});

test("Text just typed stays as the page changes to phone width @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Turned");
  await saveElsewhere(request, chat, "Half");
  await openChat(page, chat);
  await expect(messageBox(page)).toHaveValue("Half");
  // The save waits, so nothing but this browser has the newest text as the width changes.
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`**/conversations/${chat.id}/draft`, async (route) => {
    await answered;
    await route.continue();
  });
  await messageBox(page).fill("Half and the rest");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Chats", exact: true })).toBeVisible();
  await expect(messageBox(page)).toHaveValue("Half and the rest");
  answer();
  await expect.poll(saved(request, chat)).toBe("Half and the rest");
  await expect(messageBox(page)).toHaveValue("Half and the rest");
});

test("Text typed over the same draft isn't replaced by one saved elsewhere @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Same");
  await saveElsewhere(request, chat, "Pasted again");
  await openChat(page, chat);
  await expect(messageBox(page)).toHaveValue("Pasted again");
  // This browser's text goes to the account after the other's.
  const elsewhere = Promise.withResolvers<void>();
  await page.route(`**/conversations/${chat.id}/draft`, async (route) => {
    await elsewhere.promise;
    await route.continue();
  });
  await messageBox(page).fill("Pasted again");
  await saveElsewhere(request, chat, "From elsewhere");
  elsewhere.resolve();
  await expect.poll(saved(request, chat)).toBe("Pasted again");
  await expect(messageBox(page)).toHaveValue("Pasted again");
});

test("Text saved again after a reload isn't replaced by an earlier read @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Read Late", "One");
  const next = await createChat(request, "Saved Next");
  await saveElsewhere(request, chat, "Older");
  // Studio takes the text only once the chat has been read, and what was read lands after.
  let taking: Promise<void> | undefined;
  await page.route(/\/conversations\/[^/]+\/draft$/, async (route) => {
    if (!taking) return route.fulfill({ status: 400, json: {} });
    await taking;
    await route.continue();
  });
  const saving = (of: { id: string }) =>
    page.waitForRequest((r) => r.url().endsWith(`/conversations/${of.id}/draft`));
  const type = async (of: { id: string; title: string }, text: string) => {
    await openChat(page, of);
    const refused = page.waitForResponse((r) => r.url().endsWith(`/conversations/${of.id}/draft`));
    await messageBox(page).fill(text);
    await refused;
  };
  await type(chat, "Older and newer");
  await type(next, "Saved after it");
  const read = Promise.withResolvers<void>();
  const land = Promise.withResolvers<void>();
  await page.route(new RegExp(`/conversations/${chat.id}(\\?|$)`), async (route) => {
    // A save sent as the page goes can get past the route above.
    if (!taking) await saveElsewhere(request, chat, "Older");
    taking = read.promise;
    const response = await route.fetch();
    read.resolve();
    await land.promise;
    await route.fulfill({ response });
  });
  // Saves go one at a time, so the next chat's says the page has heard of this one's.
  const heard = saving(next);
  await page.goto(`/chat/${chat.id}`);
  await heard;
  land.resolve();
  // The message comes with the read, and the draft it brought.
  await expect(log(page).getByText("One", { exact: true })).toBeVisible();
  await expect(messageBox(page)).toHaveValue("Older and newer");
  expect(await saved(request, chat)()).toBe("Older and newer");
});

test("A message that fails keeps what was typed just before it did @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Typed On");
  const fail = Promise.withResolvers<void>();
  await page.route(`**/conversations/${chat.id}/messages`, async (route) => {
    await fail.promise;
    await route.fulfill({ status: 400, json: { error: "Refused for now" } });
  });
  // Typing rests only once the test says so.
  await page.clock.install();
  await openChat(page, chat);
  const sending = page.waitForRequest(`**/conversations/${chat.id}/messages`);
  await say(page, "Refused");
  await sending;
  await messageBox(page).fill("Typed since");
  fail.resolve();
  await expect(messageBox(page)).toHaveValue("Refused\n\nTyped since");
  await page.clock.runFor(1000);
  await expect.poll(saved(request, chat)).toBe("Refused\n\nTyped since");
  await page.clock.runFor(1000);
  await openChat(page, chat);
  await expect(messageBox(page)).toHaveValue("Refused\n\nTyped since");
});

test("A message that fails after a change of width is put back in the box @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Turned Sending");
  const fail = Promise.withResolvers<void>();
  await page.route(`**/conversations/${chat.id}/messages`, async (route) => {
    await fail.promise;
    await route.fulfill({ status: 400, json: { error: "Refused for now" } });
  });
  await openChat(page, chat);
  const sending = page.waitForRequest(`**/conversations/${chat.id}/messages`);
  await say(page, "Refused");
  await sending;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Chats", exact: true })).toBeVisible();
  await messageBox(page).fill("Typed since");
  fail.resolve();
  await expect(page.getByText(/Refused for now/).first()).toBeVisible();
  await expect(messageBox(page)).toHaveValue("Refused\n\nTyped since");
  await expect.poll(saved(request, chat)).toBe("Refused\n\nTyped since");
});

test("Text typed in one tab shows in another, and what each then types stays @shared", async ({
  context,
  page,
  request,
}) => {
  const other = await context.newPage();
  // Studio has each text and has told both tabs before the first hears that it was saved.
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/preferences", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    const response = await route.fetch();
    await answered;
    await route.fulfill({ response });
  });
  await page.goto("/chat/new");
  await other.goto("/chat/new");
  await expect(messageBox(other)).toBeVisible();
  await messageBox(page).fill("In the first");
  await expect(messageBox(other)).toHaveValue("In the first");
  await messageBox(other).fill("In the second");
  answer();
  await other.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().endsWith("/api/preferences"),
  );
  await request.patch("/api/preferences", { data: { chatDraft: "From elsewhere" } });
  // Events come in order, so a chat made since shows once each tab has heard of that draft.
  const later = await chatWithReply(request, "Heard After", "One");
  for (const tab of [page, other])
    await expect(tab.getByRole("link", { name: new RegExp(`^${later.title} `) })).toBeVisible();
  await expect(messageBox(page)).toHaveValue("In the first");
  await expect(messageBox(other)).toHaveValue("In the second");
});
