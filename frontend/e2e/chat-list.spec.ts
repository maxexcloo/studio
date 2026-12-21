import { expect, open, test, unique } from "./fixtures";
import { pick } from "./helpers";
import { chatWithReply, createChat, log, openChat, say } from "./helpers-chat";

test("A pinned chat heads the list under Pinned until it's unpinned @shared", async ({
  page,
  request,
}) => {
  const tag = unique("Pins").replace(/\W/g, "");
  const older = await chatWithReply(request, `${tag} Older`, "Listed.");
  await chatWithReply(request, `${tag} Newer`, "Listed.");
  await open(page, "/chat");
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill(tag);
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  const pinned = chats.getByRole("region", { name: "Pinned", exact: true });
  const row = chats.getByRole("button", { name: new RegExp(`^${older.title} `) });
  // A chat without pictures has no picture tile.
  await expect(row.locator("img")).toHaveCount(0);
  await row.click({ button: "right" });
  await pick(page, "Pin");
  await expect(pinned.getByRole("button", { name: new RegExp(`^${older.title} `) })).toBeVisible();
  await row.click({ button: "right" });
  await pick(page, "Unpin");
  await expect(pinned).toHaveCount(0);
  await expect(row).toBeVisible();
  // The row's own ⋯ opens the same menu without opening the chat.
  const address = page.url();
  await row.hover();
  await chats.getByRole("button", { name: `More for ${older.title}`, exact: true }).click();
  await pick(page, "Pin");
  await expect(pinned).toBeVisible();
  expect(page.url()).toBe(address);
});

test("A chat's Standing Instructions… reach the model with every reply @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Instructed");
  await openChat(page, chat);
  await page.getByRole("button", { name: "Chat Menu", exact: true }).click();
  await pick(page, "Standing Instructions…");
  const dialog = page.getByRole("dialog", { name: "Standing Instructions", exact: true });
  await dialog.getByRole("textbox", { name: "Instructions" }).fill("Answer like a pirate.");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Clear Standing Instructions" })).toBeVisible();
  await say(page, "fixture:system");
  await expect(log(page).getByText(/Answer like a pirate\./)).toBeVisible();
});

test("New Chat starts a chat from an open one", async ({ page, request }) => {
  const chat = await chatWithReply(request, "Open Already", "Earlier answer.");
  await openChat(page, chat);
  await page.getByRole("button", { name: "New Chat", exact: true }).last().click();
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
});
