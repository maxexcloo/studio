// Chat in the Solid app: it has no address per chat, so a chat is opened from its list.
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

/** Opens a chat from the list by searching its title; on phones the list is the chat home. */
export async function openChat(page: Page, title: string) {
  await open(page, "/chat");
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill(title);
  await chats.getByText(title, { exact: true }).click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
}

/** Scrolls the open chat to its top: its pane on desktop, the window on a phone. */
export const toTop = (page: Page) =>
  log(page).evaluate((element) => {
    const pane = element.closest<HTMLElement>(".pane")!;
    const scroller =
      getComputedStyle(pane).overflowY === "visible" ? document.scrollingElement! : pane;
    scroller.scrollTop = 0;
  });

/** Opens an empty chat. */
export async function newChat(page: Page) {
  await open(page, "/chat");
  await page.getByRole("button", { name: "New Chat", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
}

/** Types a message and sends it. */
export async function say(page: Page, text: string) {
  await messageBox(page).fill(text);
  await send(page).click();
}

/** An earlier reply with its actions showing: phones show only the last turn's until it's tapped. */
export async function earlier(page: Page, text: string) {
  const message = log(page)
    .locator("[data-message]")
    .filter({ has: page.getByText(text, { exact: true }) });
  if (isPhone(page)) await message.getByText(text, { exact: true }).tap();
  return message;
}
