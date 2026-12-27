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
  await expect(log(page).getByRole("button", { name: "Retry", exact: true })).toBeHidden();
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
