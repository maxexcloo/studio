import { expect, test } from "./fixtures";
import { createChat, messageBox, openChat } from "./helpers-chat";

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
