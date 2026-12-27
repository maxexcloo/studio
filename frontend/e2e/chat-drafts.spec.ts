import { expect, test } from "./fixtures";
import { chatWithReply, createChat, messageBox, openChat } from "./helpers-chat";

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
