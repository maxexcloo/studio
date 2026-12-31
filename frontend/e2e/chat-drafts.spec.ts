import type { APIRequestContext, Page } from "@playwright/test";

import { expect, generate, open, solidPng, test, unique } from "./fixtures";
import { closeFilters, pick, pickFilter, tab, viewerAction } from "./helpers";
import {
  answered,
  chatWithReply,
  createChat,
  log,
  messageBox,
  newChat,
  openChat,
  say,
  send,
  withActions,
} from "./helpers-chat";
import { showCard } from "./helpers-dream";

const attachText = async (page: Page, name: string) => {
  await page.getByRole("button", { name: "Attach Files", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Attach Files", exact: true });
  const stored = page.waitForResponse((r) => r.url().includes("/chat/files?") && r.ok());
  const input = picker.getByLabel("Upload Files", { exact: true });
  await input.focus();
  await input.setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from("Shot one.") });
  await stored;
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: `Remove ${name}`, exact: true })).toBeVisible();
};

/** Pastes a picture into the message box, which uploads it. */
const pastePicture = (page: Page) =>
  messageBox(page).evaluate(
    (box, png) => {
      const files = new DataTransfer();
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      files.items.add(new File([bytes], "pasted.png", { type: "image/png" }));
      box.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: files }));
    },
    solidPng(24, 24, [40, 120, 200]).toString("base64"),
  );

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

test("Text sent or cleared on another device is gone here too, but not newer text @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Two Devices", "One");
  const other = await chatWithReply(request, "Meanwhile", "Two");
  const path = `/api/plugins/chat/conversations/${chat.id}`;
  const go = async ({ title }: { title: string }) => {
    await page.getByRole("link", { name: new RegExp(`^${title} `) }).click();
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  };
  const type = async (text: string) => {
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().endsWith(`${path}/draft`),
    );
    await messageBox(page).fill(text);
    await saved;
  };
  await openChat(page, chat);
  // Another message sent elsewhere leaves this one be.
  await type("Sent elsewhere");
  await request.post(`${path}/messages`, { data: { content: "fixture:reply Another." } });
  await expect(log(page).getByText("Another.", { exact: true })).toBeVisible();
  await expect(messageBox(page)).toHaveValue("Sent elsewhere");
  // The chat stays open here as that is sent.
  await request.post(`${path}/messages`, { data: { content: "Sent elsewhere" } });
  await expect(log(page).getByText("Sent elsewhere", { exact: true })).toBeVisible();
  await expect(messageBox(page)).toHaveValue("");
  // Or as another chat shows.
  await type("Sent from another chat");
  await go(other);
  await request.post(`${path}/messages`, { data: { content: "Sent from another chat" } });
  await go(chat);
  await expect(messageBox(page)).toHaveValue("");
  await type("Cleared elsewhere");
  // While this device is closed.
  await open(page, "about:blank");
  await request.put(`${path}/draft`, { data: { unsent: "" } });
  await openChat(page, chat);
  await expect(messageBox(page)).toHaveValue("");
  // The account can't take what is typed next.
  await page.route(`**${path}/draft`, (route) => route.abort());
  await messageBox(page).fill("Newer");
  await request.put(`${path}/draft`, { data: { unsent: "" } });
  await go(other);
  await go(chat);
  await expect(messageBox(page)).toHaveValue("Newer");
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
  await attachText(page, "shots.md");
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
  await expect(page.getByRole("button", { name: "Remove shots.md", exact: true })).toBeVisible();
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

/** Holds what `path` is sent, to be refused, or let through, when the test says so. */
async function holdSend(page: Page, path: string) {
  const held = Promise.withResolvers<{ status: number; json: object } | undefined>();
  await page.route(path, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const answer = await held.promise;
    await (answer ? route.fulfill(answer) : route.fallback());
  });
  const sent = () =>
    page.waitForRequest(
      (r) => r.method() === "POST" && /\/conversations(\/[^/]+\/messages)?$/.test(r.url()),
    );
  return {
    sent,
    refuse: () => held.resolve({ status: 400, json: { error: "Refused for now" } }),
    take: () => held.resolve(undefined),
  };
}
/** Where a new chat is made. */
const MAKES = "**/api/plugins/chat/conversations";
/** Opens New Chat without the event stream, which could bring another spec's draft of it. */
async function newChatAlone(page: Page) {
  await page.route(/\/api\/events/, () => {});
  await newChat(page);
}
const goTo = async (page: Page, chat: { title: string }) => {
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  await chats.getByRole("link", { name: new RegExp(`^${chat.title} `) }).click();
  await expect(page.getByRole("heading", { name: chat.title, exact: true })).toBeVisible();
};

test("A new chat that fails goes back to New Chat with its words, settings and file, and goes again @shared", async ({
  page,
}) => {
  await newChatAlone(page);
  const settings = page.getByRole("button", { name: "Chat Settings", exact: true });
  const high = page
    .getByRole("group", { name: "Variety", exact: true })
    .getByRole("button", { name: /^High/ });
  await settings.click();
  await high.click();
  await attachText(page, "shots.md");
  const making = await holdSend(page, MAKES);
  const first = making.sent();
  await say(page, "Never made");
  const body = (await first).postDataJSON();
  expect(body).toMatchObject({ message: { content: "Never made" }, variety: "high" });
  expect(body.message.files).toHaveLength(1);
  // It opens at once as a chat of its own, which takes what is typed next.
  await expect(page).toHaveURL(new RegExp(`/chat/${body.id}$`));
  await expect(log(page).getByText("Never made", { exact: true })).toBeVisible();
  await messageBox(page).fill("Typed since");
  making.refuse();
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(messageBox(page)).toHaveValue("Never made\n\nTyped since");
  await expect(page.getByText("Refused for now", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove shots.md", exact: true })).toBeVisible();
  await settings.click();
  await expect(high).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await page.unroute(MAKES);
  const again = making.sent();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  const retried = (await again).postDataJSON();
  expect(retried).toMatchObject({
    message: { content: "Never made\n\nTyped since", files: body.message.files },
    variety: "high",
  });
  expect(retried.id).not.toBe(body.id);
  await expect(page).toHaveURL(new RegExp(`/chat/${retried.id}$`));
  await expect(messageBox(page)).toHaveValue("");
  await expect(page.getByRole("button", { name: "Remove shots.md", exact: true })).toBeHidden();
});

test("A new chat that fails after moving to another waits in New Chat @shared", async ({
  page,
  request,
}) => {
  const other = await chatWithReply(request, "Moved On", "Two");
  await newChatAlone(page);
  await attachText(page, "shots.md");
  const making = await holdSend(page, MAKES);
  const sent = making.sent();
  await say(page, "Never made");
  await sent;
  await goTo(page, other);
  await messageBox(page).fill("Meant for the other");
  making.refuse();
  await expect(page.getByText(/waits in New Chat. Refused for now/)).toBeVisible();
  await expect(page.getByRole("heading", { name: other.title, exact: true })).toBeVisible();
  await expect(messageBox(page)).toHaveValue("Meant for the other");
  await expect(log(page).getByText(/Refused for now/)).toBeHidden();
  await toNewChat(page);
  await expect(messageBox(page)).toHaveValue("Never made");
  await expect(page.getByRole("button", { name: "Remove shots.md", exact: true })).toBeVisible();
});

test("A new chat that fails after a change of width goes back to New Chat @shared", async ({
  page,
}) => {
  await newChatAlone(page);
  const making = await holdSend(page, MAKES);
  const sent = making.sent();
  await say(page, "Never made");
  const { id } = (await sent).postDataJSON();
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Chats", exact: true })).toBeVisible();
  await messageBox(page).fill("Typed since");
  making.refuse();
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(page.getByText(/waits in New Chat. Refused for now/)).toBeVisible();
  await expect(messageBox(page)).toHaveValue("Never made\n\nTyped since");
});

test("A message that fails puts its file back with its words, and Retry sends both @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "File Back");
  await openChat(page, chat);
  await attachText(page, "shots.md");
  const path = `**/conversations/${chat.id}/messages`;
  const sending = await holdSend(page, path);
  const first = sending.sent();
  await say(page, "Refused");
  const { files } = (await first).postDataJSON();
  expect(files).toHaveLength(1);
  const file = page.getByRole("button", { name: "Remove shots.md", exact: true });
  await expect(file).toBeHidden();
  sending.refuse();
  await expect(file).toBeVisible();
  await expect(messageBox(page)).toHaveValue("Refused");
  await page.unroute(path);
  const again = sending.sent();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  expect((await again).postDataJSON()).toMatchObject({ content: "Refused", files });
  await expect(file).toBeHidden();
  await expect(messageBox(page)).toHaveValue("");
});

test("A message that goes once its chat is left leaves both chats' words alone @shared", async ({
  page,
  request,
}) => {
  const first = await chatWithReply(request, "Goes Later", "One");
  const second = await chatWithReply(request, "Left For", "Two");
  await openChat(page, first);
  const sending = await holdSend(page, `**/conversations/${first.id}/messages`);
  const sent = sending.sent();
  await say(page, "fixture:reply Went.");
  await sent;
  await messageBox(page).fill("Typed next");
  await goTo(page, second);
  await messageBox(page).fill("Meant for the second");
  sending.take();
  await expect.poll(saved(request, first)).toBe("Typed next");
  await expect(messageBox(page)).toHaveValue("Meant for the second");
  await goTo(page, first);
  await expect(messageBox(page)).toHaveValue("Typed next");
  await answered(page, "Went.");
  await expect(log(page).getByText("fixture:reply Went.", { exact: true })).toHaveCount(1);
});

test("What is attached stays with its chat, as an upload finishes after it is left @shared", async ({
  page,
  request,
}) => {
  const [first, second] = [
    await chatWithReply(request, "Attached Here", "One"),
    await chatWithReply(request, "Not Here", "Two"),
  ];
  const stored = Promise.withResolvers<void>();
  await openChat(page, first);
  await attachText(page, "shots.md");
  await page.route("**/api/media/import", async (route) => {
    await stored.promise;
    await route.fallback();
  });
  await pastePicture(page);
  const file = page.getByRole("button", { name: "Remove shots.md", exact: true });
  const picture = page.getByRole("button", { name: "Remove pasted.png", exact: true });
  await expect(picture).toBeVisible();
  await goTo(page, second);
  await expect(file).toBeHidden();
  await expect(picture).toBeHidden();
  const done = page.waitForResponse((r) => r.url().endsWith("/api/media/import") && r.ok());
  stored.resolve();
  await done;
  await toNewChat(page);
  await expect(file).toBeHidden();
  await goTo(page, first);
  await expect(file).toBeVisible();
  await expect(picture).toBeVisible();
  // A change of width makes the message box anew.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Chats", exact: true })).toBeVisible();
  await expect(file).toBeVisible();
  const sent = page.waitForRequest(`**/conversations/${first.id}/messages`);
  await send(page).click();
  const { files, images } = (await sent).postDataJSON();
  expect([files.length, images.length]).toEqual([1, 1]);
  await expect(file).toBeHidden();
});

test("A new chat's settings and file stay as the page changes width @shared", async ({ page }) => {
  await newChatAlone(page);
  const settings = page.getByRole("button", { name: "Chat Settings", exact: true });
  const high = page
    .getByRole("group", { name: "Variety", exact: true })
    .getByRole("button", { name: /^High/ });
  await settings.click();
  await high.click();
  await attachText(page, "shots.md");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Chats", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove shots.md", exact: true })).toBeVisible();
  await settings.click();
  await expect(high).toHaveAttribute("aria-pressed", "true");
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

test("A question about a card refused at once waits in New Chat with its words, picture and file @shared", async ({
  page,
  request,
}) => {
  // Refused in the page itself, so the answer can come before the new chat's address shows, as it
  // did on the first run of a Studio just started.
  await page.addInitScript(() => {
    const ask = window.fetch;
    window.fetch = (input, init) => {
      const request = new Request(input, init);
      return request.method === "POST" && request.url.endsWith("/chat/conversations")
        ? Promise.resolve(Response.json({ error: "Refused for now" }, { status: 400 }))
        : ask(request);
    };
  });
  await showCard(page, request, "image");
  await page.getByRole("button", { name: "Details" }).first().click();
  const sheet = page.getByRole("dialog", { name: "Details" });
  await sheet.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Why This Card?");
  await expect(page.getByText(/Refused for now/).first()).toBeVisible();
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(messageBox(page)).toHaveValue("Why did Dream show me this card?");
  await expect(page.getByRole("button", { name: /^Remove Dream card/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
});

test("A picture still uploading as its new chat is refused goes back with it and sends @shared", async ({
  page,
}) => {
  await newChatAlone(page);
  const making = await holdSend(page, MAKES);
  const stored = Promise.withResolvers<void>();
  await page.route("**/api/media/import", async (route) => {
    await stored.promise;
    await route.fallback();
  });
  const first = making.sent();
  await say(page, "Never made");
  await expect(page).toHaveURL(new RegExp(`/chat/${(await first).postDataJSON().id}$`));
  await pastePicture(page);
  const picture = page.getByRole("button", { name: "Remove pasted.png", exact: true });
  await expect(picture).toBeVisible();
  making.refuse();
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(picture).toBeVisible();
  // Shown from this device until it is stored.
  const shows = picture.locator("..").locator("img");
  await expect
    .poll(() => shows.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBe(24);
  stored.resolve();
  await expect(shows).not.toHaveAttribute("src", /^blob:/);
  await expect(send(page)).toBeEnabled();
});

test("A video's frame picked in Attach Files goes to the chat it was picked in @shared", async ({
  page,
  request,
}) => {
  const [first, second] = [
    await chatWithReply(request, "Frame Here", "One"),
    await chatWithReply(request, "No Frame", "Two"),
  ];
  const prompt = unique("Clip to attach");
  await generate(request, { prompt }, "done", { kind: "video", model: "fixture-video" });
  const ready = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  await page.route("**/api/reference-assets/from-gallery", async (route) => {
    asked.resolve();
    await ready.promise;
    await route.fallback();
  });
  await openChat(page, first);
  await page.getByRole("button", { name: "Attach Files", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Attach Files", exact: true });
  // The picker lists one type at a time, images first.
  await picker.getByRole("button", { name: "Filters", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Filters", exact: true });
  await pickFilter(panel, "Type", "Video");
  await closeFilters(panel);
  await picker.getByRole("textbox", { name: /^Search/ }).fill(prompt);
  const pictures = picker.getByRole("group", { name: "Pictures", exact: true });
  await pictures.getByRole("button", { name: prompt }).click();
  await asked.promise;
  await page.keyboard.press("Escape");
  await goTo(page, second);
  const done = page.waitForResponse((r) => r.url().endsWith("/from-gallery") && r.ok());
  ready.resolve();
  await done;
  const attached = page.getByRole("button", { name: /^Remove / });
  await goTo(page, first);
  await expect(attached).toHaveCount(1);
  await goTo(page, second);
  await expect(attached).toHaveCount(0);
});

test("A handed draft typed over keeps its picture with its words in New Chat @shared", async ({
  page,
  request,
}) => {
  // Held back, the event stream can't bring another spec's New Chat draft, which the account shares.
  await page.route(/\/api\/events/, () => {});
  const other = await chatWithReply(request, "Other", "One");
  const [image] = (await generate(request, { prompt: unique("A pier to ask about") })).results;
  await open(page, `/images/${image}`);
  await viewerAction(page, "Chat About This");
  await expect(page).toHaveURL(/\/chat\/new$/);
  const attached = page.getByRole("button", { name: /^Remove / });
  await expect(attached).toHaveCount(2);
  await messageBox(page).fill("Why so grey?");
  await goTo(page, other);
  await expect(attached).toHaveCount(0);
  await toNewChat(page);
  await expect(messageBox(page)).toHaveValue("Why so grey?");
  await expect(attached).toHaveCount(2);
});

for (const by of ["New Chat", "its own chat"])
  test(`A new chat refused after leaving ${by} for Images leaves the person there @shared`, async ({
    page,
  }) => {
    await newChatAlone(page);
    const making = await holdSend(page, MAKES);
    const first = making.sent();
    await say(page, "Never made");
    await expect(page).toHaveURL(new RegExp(`/chat/${(await first).postDataJSON().id}$`));
    if (by === "New Chat") await toNewChat(page);
    await tab(page, "Images").click();
    await expect(page).toHaveURL(/\/images$/);
    making.refuse();
    await expect(page.getByText(/waits in New Chat/).first()).toBeVisible();
    await expect(page).toHaveURL(/\/images$/);
    await tab(page, "Chat").click();
    await expect(page).toHaveURL(/\/chat\/new$/);
    await expect(messageBox(page)).toHaveValue("Never made");
  });

test("Words typed into an edit come back after a reload, until it is cancelled @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Edit Kept", "First answer.");
  await openChat(page, chat);
  const asked = await withActions(page, "fixture:reply First answer.");
  await asked.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Edit Message", exact: true });
  await expect(editor).toBeFocused();
  await editor.pressSequentially(" Then more.");
  await page.reload();
  await expect(editor).toHaveValue("fixture:reply First answer. Then more.");
  // It opened by itself, so it leaves the focus where it was.
  await expect(editor).not.toBeFocused();
  await editor.press("Escape");
  await expect(editor).toBeHidden();
  await page.reload();
  await expect(log(page).getByText("First answer.", { exact: true })).toBeVisible();
  await expect(editor).toBeHidden();
});

test("An edit's words stay while it is sent, until Studio has taken them @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Edit Sent", "First answer.");
  const other = await chatWithReply(request, "Edit Left", "Elsewhere.");
  const edit = `**/api/plugins/chat/conversations/${chat.id}/messages/*`;
  const editor = page.getByRole("textbox", { name: "Edit Message", exact: true });
  const sendEdit = async (words: string) => {
    const sent = page.waitForRequest((r) => r.method() === "PUT" && r.url().includes("/messages/"));
    await editor.fill(words);
    await editor.press("ControlOrMeta+Enter");
    await sent;
    await expect(editor).toBeHidden();
  };
  const go = (title: string) => page.getByRole("link", { name: new RegExp(`^${title} `) }).click();
  let over = Promise.withResolvers<void>();
  await page.route(edit, async (route) => {
    await over.promise;
    await route.fulfill({ status: 400, json: { error: "Refused for now" } });
  });
  await openChat(page, chat);
  const asked = await withActions(page, "fixture:reply First answer.");
  await asked.getByRole("button", { name: "Edit", exact: true }).click();
  // The page goes before Studio answers.
  await sendEdit("fixture:reply Second answer.");
  await page.reload();
  over.resolve();
  await expect(editor).toHaveValue("fixture:reply Second answer.");
  // The chat is left before Studio refuses it.
  over = Promise.withResolvers<void>();
  await sendEdit("fixture:reply Third answer.");
  await go(other.title);
  await expect(log(page).getByText("Elsewhere.", { exact: true })).toBeVisible();
  over.resolve();
  await expect(page.getByText("Refused for now", { exact: true }).first()).toBeVisible();
  await go(chat.title);
  await expect(editor).toHaveValue("fixture:reply Third answer.");
  // Refused with its chat open, it opens again too.
  over = Promise.withResolvers<void>();
  await sendEdit("fixture:reply Fourth answer.");
  over.resolve();
  await expect(editor).toHaveValue("fixture:reply Fourth answer.");
  await page.unroute(edit);
  await sendEdit("fixture:reply Last answer.");
  await expect(log(page).getByText("Last answer.", { exact: true })).toBeVisible();
  await page.reload();
  await expect(log(page).getByText("Last answer.", { exact: true })).toBeVisible();
  await expect(editor).toBeHidden();
});

test("An edit taken as the page reloads doesn't come back on its earlier version @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Edit Taken", "First answer.");
  await openChat(page, chat);
  // Studio takes it, and the page goes before it hears.
  const taken = Promise.withResolvers<void>();
  await page.route(`**/conversations/${chat.id}/messages/*`, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await route.fetch();
    taken.resolve();
  });
  const asked = await withActions(page, "fixture:reply First answer.");
  await asked.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Edit Message", exact: true });
  await editor.fill("fixture:reply Second answer.");
  await editor.press("ControlOrMeta+Enter");
  await taken.promise;
  await page.reload();
  await withActions(page, "fixture:reply Second answer.");
  await page.getByRole("button", { name: "Previous Version", exact: true }).first().click();
  await expect(log(page).getByText("First answer.", { exact: true })).toBeVisible();
  await expect(editor).toBeHidden();
});

test("An edit can't be sent while a reply runs @shared", async ({ page, request }) => {
  const chat = await chatWithReply(request, "Edit Waits", "First answer.");
  await openChat(page, chat);
  const asked = await withActions(page, "fixture:reply First answer.");
  await asked.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Edit Message", exact: true });
  await editor.fill("fixture:reply Second answer.");
  const press = page
    .locator("[data-message]")
    .filter({ has: editor })
    .getByRole("button", { name: "Send", exact: true });
  await expect(press).toBeEnabled();
  await request.post(`/api/plugins/chat/conversations/${chat.id}/messages`, {
    data: { content: "fixture:hold Partial" },
  });
  await expect(press).toBeDisabled();
  await editor.press("ControlOrMeta+Enter");
  await expect(editor).toHaveValue("fixture:reply Second answer.");
});
