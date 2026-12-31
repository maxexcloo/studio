import { expect, test } from "./fixtures";
import { chatWithReply, log, openChat, withActions } from "./helpers-chat";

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
