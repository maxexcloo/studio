import { expect, test } from "./fixtures";
import { chatWithReply, log, openChat } from "./helpers-chat";

test("A reply waiting on its model says why, in the thread and the list, and stops @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Waiting", "Earlier answer.");
  // The fake loads no models, so the chat reads as waiting on one here.
  const waiting = { status: "running", turn: "t-wait", waiting: "Loading Fixture Chat" };
  await page.route(`**/api/plugins/chat/conversations/${chat.id}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const thread = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...thread, conversation: { ...thread.conversation, ...waiting } },
    });
  });
  await page.route(/\/api\/plugins\/chat\/conversations(\?.*)?$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const list = await (await route.fetch()).json();
    for (const c of list.items ?? []) if (c.id === chat.id) Object.assign(c, waiting);
    await route.fulfill({ json: list });
  });
  await openChat(page, chat);
  await expect(log(page).getByText("Loading Fixture Chat", { exact: true })).toBeVisible();
  const row = page
    .getByRole("navigation", { name: "Chats", exact: true })
    .getByRole("button", { name: new RegExp(`^${chat.title} `) });
  await expect(row).toContainText("Loading Fixture Chat");
  const stopped = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith(`/conversations/${chat.id}/stop`),
  );
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await stopped;
});
