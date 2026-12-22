import { expect, test } from "./fixtures";
import {
  answered,
  chatWithReply,
  createChat,
  log,
  messageBox,
  openChat,
  say,
} from "./helpers-chat";

test("Chat's keys search, start a chat and copy the last reply from the message box @shared", async ({
  context,
  page,
  request,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { id, title } = await chatWithReply(request, "Keys", "The copied reply.");
  await openChat(page, { id, title });
  await messageBox(page).focus();
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("The copied reply.");
  await page.keyboard.press("ControlOrMeta+K");
  await expect(page.getByRole("textbox", { name: "Search Chats", exact: true })).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+O");
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
  await expect(messageBox(page)).toBeFocused();
});

test("Up in an empty message box edits the last message, and Escape stops a reply @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Keys");
  await openChat(page, { id, title });
  await say(page, "fixture:reply Noted.");
  await answered(page, "Noted.");
  await messageBox(page).press("ArrowUp");
  const edit = page.getByRole("textbox", { name: "Edit Message", exact: true });
  await expect(edit).toHaveValue("fixture:reply Noted.");
  await edit.press("Escape");
  await expect(edit).toBeHidden();
  await say(page, "fixture:hold Partial");
  await expect(log(page).getByText("Partial", { exact: true })).toBeVisible();
  await messageBox(page).press("Escape");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeHidden();
  await expect(log(page).getByText("Partial", { exact: true })).toBeVisible();
});
