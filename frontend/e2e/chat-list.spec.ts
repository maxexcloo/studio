import { expect, open, test, unique } from "./fixtures";
import { closeFilters, pick, pickFilter, tab } from "./helpers";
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
  const row = chats.getByRole("link", { name: new RegExp(`^${older.title} `) });
  // A chat without pictures has no picture tile.
  await expect(row.locator("img")).toHaveCount(0);
  await row.click({ button: "right" });
  await pick(page, "Pin");
  await expect(pinned.getByRole("link", { name: new RegExp(`^${older.title} `) })).toBeVisible();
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

test("Chat Settings beside the model set a chat's Standing Instructions and Variety @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Instructed");
  await openChat(page, chat);
  const settings = page.getByRole("button", { name: "Chat Settings", exact: true });
  const variety = page.getByRole("group", { name: "Variety", exact: true });
  await settings.click();
  const saved = page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().endsWith(`/conversations/${chat.id}`),
  );
  await variety.getByRole("button", { name: /^High/ }).click();
  expect((await saved).postDataJSON().variety).toBe("high");
  await settings.click();
  await expect(variety.getByRole("button", { name: /^High/, pressed: true })).toBeVisible();
  await page.getByRole("button", { name: /^Standing Instructions…/ }).click();
  const dialog = page.getByRole("dialog", { name: "Standing Instructions", exact: true });
  await dialog.getByRole("textbox", { name: "Instructions" }).fill("Answer like a pirate.");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await settings.click();
  await expect(
    page.getByRole("button", { name: /^Standing Instructions…\s*Answer like a pirate\./ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await say(page, "fixture:system");
  await expect(log(page).getByText(/Answer like a pirate\./)).toBeVisible();
});

test("Chat Settings hold a chat's Enhance, and Use Default puts it back @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Unguided");
  await openChat(page, chat);
  await page.getByRole("button", { name: "Chat Settings", exact: true }).click();
  const enhance = page.getByRole("group", { name: "Enhance Prompts", exact: true });
  const follows = enhance.getByRole("button", { name: /^Follow Guides/ });
  const reset = enhance.getByRole("button", { name: "Use Default", exact: true });
  const saved = () =>
    page.waitForRequest(
      (r) => r.method() === "PUT" && r.url().endsWith(`/conversations/${chat.id}`),
    );
  await expect(follows).toHaveAttribute("aria-pressed", "true");
  await expect(reset).toBeDisabled();
  const off = saved();
  await follows.click();
  expect((await off).postDataJSON()).toEqual({ enhance: "", enhanceAddOns: [] });
  await expect(follows).toHaveAttribute("aria-pressed", "false");
  const level = saved();
  await enhance.getByRole("button", { name: /^Tidy/ }).click();
  expect((await level).postDataJSON()).toEqual({ enhance: "improve:tidy", enhanceAddOns: [] });
  const back = saved();
  await reset.click();
  expect((await back).postDataJSON()).toEqual({ enhance: "", enhanceDefault: true });
  await expect(follows).toHaveAttribute("aria-pressed", "true");
  await expect(reset).toBeDisabled();
});

test("New Chat starts a chat from an open one", async ({ page, request }) => {
  const chat = await chatWithReply(request, "Open Already", "Earlier answer.");
  await openChat(page, chat);
  await page.getByRole("button", { name: "New Chat", exact: true }).last().click();
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
});

test("Chats sort by name, filter to pinned or made media, and Use Default restores them @shared", async ({
  page,
  request,
}) => {
  const tag = unique("Sorts").replace(/\W/g, "");
  const apple = await chatWithReply(request, `${tag} Apple`, "Listed.");
  const banana = await chatWithReply(request, `${tag} Banana`, "Listed.");
  await open(page, "/chat");
  // The list is a sidebar on desktop and a page of its own on phones.
  const side = page.locator('aside[aria-label="Chats"], section[aria-label="Chats"]');
  await side.getByRole("textbox", { name: "Search Chats", exact: true }).fill(tag);
  const rows = side.getByRole("navigation").getByRole("link", { name: new RegExp(`^${tag} `) });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(banana.title);
  await side.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Name A–Z");
  await expect(rows.first()).toContainText(apple.title);
  await request.put(`/api/plugins/chat/conversations/${banana.id}`, {
    data: { title: banana.title, model: "fixture-chat", pinned: true },
  });
  await page.reload();
  await side.getByRole("textbox", { name: "Search Chats", exact: true }).fill(tag);
  // The sort is kept, and a pinned chat still heads the list.
  await expect(rows.first()).toContainText(banana.title);
  const filters = side.getByRole("button", { name: "Filters", exact: true });
  await filters.click();
  const panel = page.getByRole("dialog", { name: "Filters", exact: true });
  await pickFilter(panel, "Pinned", "Pinned");
  await closeFilters(panel);
  await expect(rows).toHaveCount(1);
  await expect(filters).toContainText("1");
  await filters.click();
  await panel.getByRole("button", { name: "Use Default", exact: true }).click();
  await closeFilters(panel);
  await expect(rows).toHaveCount(2);
  await expect(filters).not.toContainText("1");
});

test("A new session opens on the list, and the chat opened then stays open", async ({
  page,
  request,
}) => {
  const { id, title } = await chatWithReply(request, unique("Latest"), "Listed.");
  await open(page, "/chat");
  const search = page.getByRole("textbox", { name: "Search Chats", exact: true });
  await expect(search).toBeVisible();
  await expect(page.getByRole("heading", { name: title, level: 2 })).toHaveCount(0);
  await search.fill(title);
  await page
    .getByRole("navigation", { name: "Chats", exact: true })
    .getByRole("link", { name: new RegExp(`^${title} `) })
    .click();
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
  await tab(page, "Images").click();
  await tab(page, "Chat").click();
  await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
});
