// A chat opens at its address, since the list leaves out chats with no messages.
import type { APIRequestContext, Page } from "@playwright/test";

import { expect, isPhone, open, unique } from "./fixtures";

export const messageBox = (page: Page) =>
  page.getByRole("textbox", { name: "Message", exact: true });
export const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true });
export const log = (page: Page) => page.getByRole("log", { name: "Messages", exact: true });

/** Starts a chat through the API under a unique title. */
export async function createChat(api: APIRequestContext, prefix: string) {
  const title = unique(prefix);
  const response = await api.post("/api/plugins/chat/conversations", {
    data: { title: "New Chat", model: "fixture-chat" },
  });
  const { id } = (await response.json()) as { id: string };
  // Renamed, the chat keeps its title rather than taking one from its first reply.
  await api.put(`/api/plugins/chat/conversations/${id}`, {
    data: { title, model: "fixture-chat" },
  });
  return { id, title };
}

/** Starts a chat through the API with one exchange, so the list shows it. */
export async function chatWithReply(api: APIRequestContext, prefix: string, reply: string) {
  const chat = await createChat(api, prefix);
  await api.post(`/api/plugins/chat/conversations/${chat.id}/messages`, {
    data: { content: `fixture:reply ${reply}` },
  });
  await expect
    .poll(async () => {
      const thread = await (await api.get(`/api/plugins/chat/conversations/${chat.id}`)).json();
      return (thread as { messages: { role: string }[] }).messages.at(-1)?.role;
    })
    .toBe("assistant");
  return chat;
}

/** Opens a chat at its address. */
export async function openChat(page: Page, chat: { id: string; title: string }) {
  await open(page, `/chat/${chat.id}`);
  await expect(page.getByRole("heading", { name: chat.title, exact: true })).toBeVisible();
}

/** Scrolls the open chat to its top: its pane on desktop, the window on a phone. */
export const toTop = (page: Page) =>
  log(page).evaluate((element) => {
    const pane = element.closest<HTMLElement>(".pane")!;
    const scroller =
      getComputedStyle(pane).overflowY === "visible" ? document.scrollingElement! : pane;
    scroller.scrollTop = 0;
  });

/** Starts a chat from what shows: an open chat's own button, or New beside the list. */
export async function toNewChat(page: Page) {
  const own = page.getByRole("button", { name: "New Chat", exact: true });
  const list = page.getByRole("button", { name: "New", exact: true });
  await expect(own.or(list).first()).toBeVisible();
  if (await own.first().isVisible()) return own.first().click();
  await list.click();
  await page.getByRole("menuitem", { name: "New Chat", exact: true }).click();
}

/** Opens an empty chat. */
export async function newChat(page: Page) {
  await open(page, "/chat");
  await toNewChat(page);
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
}

/** Types a message and sends it. */
export async function say(page: Page, text: string) {
  await messageBox(page).fill(text);
  await send(page).click();
}

/** Waits for a message to be saved and its turn to end. */
export async function answered(page: Page, text: string) {
  const message = log(page)
    .locator("[data-message]")
    .filter({ has: page.getByText(text, { exact: true }) });
  await expect(message).toBeVisible();
  await expect(log(page)).not.toHaveAttribute("aria-busy", "true");
  return message;
}

/** A saved message with its actions showing: desktop shows them on hover, phones once it's tapped. */
export async function withActions(page: Page, text: string) {
  const message = await answered(page, text);
  if (isPhone(page)) await message.getByText(text, { exact: true }).tap();
  return message;
}

/** The ⋯ menu of the open chat or Iterate, in the header that names it. */
export const headerMore = (page: Page, title: string) =>
  page
    .getByRole("heading", { name: title, exact: true, level: 2 })
    .locator("..")
    .getByRole("button", { name: "More", exact: true });
