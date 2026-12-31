import type { Page } from "@playwright/test";

import { expect, isPhone, open, test } from "./fixtures";
import { touchDrag } from "./helpers";
import { createChat, log, openChat, say } from "./helpers-chat";

const left = (page: Page, y = 300) => touchDrag(page, [330, y], [60, y]);
const right = (page: Page, y = 300) => touchDrag(page, [60, y], [330, y]);
const list = (page: Page) => page.getByRole("region", { name: "Chats", exact: true });
/** Nothing a swipe sets stays once the panes rest. */
const clean = (page: Page) =>
  expect(
    page.locator('.chat-pane:is([data-beside], [style*="translate"]), [data-beside]'),
  ).toHaveCount(0);

test.beforeEach(({ page }) => {
  test.skip(!isPhone(page), "Swipes between Chat's list and what is open are a phone's");
});

test("In Chat a left swipe shows the list and a right one goes back to the open chat", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Swiped to the List");
  await openChat(page, chat);
  await left(page);
  await expect(page).toHaveURL(/\/chat$/);
  await expect(list(page)).toBeVisible();
  await clean(page);
  // The list is the last on its side.
  await left(page);
  await expect(page).toHaveURL(/\/chat$/);
  await clean(page);
  await right(page);
  await expect(page).toHaveURL(new RegExp(`/chat/${chat.id}$`));
  await expect(list(page)).toBeHidden();
  await clean(page);
  // So is the open chat, and neither goes on to another page.
  await right(page);
  await expect(page).toHaveURL(new RegExp(`/chat/${chat.id}$`));
  await clean(page);
});

test("A right swipe on the list opens New Chat where none was open", async ({ page }) => {
  await open(page, "/chat");
  await expect(list(page)).toBeVisible();
  await right(page);
  await expect(page).toHaveURL(/\/chat\/new$/);
  await clean(page);
});

test("A session swipes to the list and back as a chat does", async ({ page }) => {
  await open(page, "/iterate/00000000-0000-4000-8000-000000005760");
  await expect(page.getByRole("region", { name: "Iterate", exact: true })).toBeVisible();
  await left(page);
  await expect(page).toHaveURL(/\/chat$/);
  await clean(page);
  await right(page);
  await expect(page).toHaveURL(/\/iterate\/00000000-0000-4000-8000-000000005760$/);
  await clean(page);
});

test("The list follows the finger, and one let go early goes back", async ({ page, request }) => {
  await openChat(page, await createChat(request, "Half Swiped"));
  const lift = await touchDrag(page, [330, 300], [250, 300], true);
  await expect(list(page)).toBeVisible();
  const { x } = (await list(page).boundingBox())!;
  expect(x).toBeGreaterThan(200);
  expect(x).toBeLessThan(400);
  // Stopped before lifting, so it isn't a flick.
  await page.waitForTimeout(150);
  await lift();
  await expect(list(page)).toBeHidden();
  await expect(page).toHaveURL(/\/chat\/.+/);
  await clean(page);
});

test("The message box, scrolling code and the screen's edges keep their swipes", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Kept Swipes");
  await openChat(page, chat);
  await say(page, `fixture:reply \`\`\`ts\nconst line = "${"wide ".repeat(60)}";\n\`\`\``);
  const code = log(page).locator("pre").last();
  await expect(code).toBeVisible();
  await expect(log(page)).not.toHaveAttribute("aria-busy", "true");
  const block = (await code.boundingBox())!;
  await left(page, block.y + block.height / 2);
  const box = (await page.getByRole("textbox", { name: /message/i }).boundingBox())!;
  await left(page, box.y + box.height / 2);
  await touchDrag(page, [385, 200], [60, 200]);
  await clean(page);
  await expect(page).toHaveURL(new RegExp(`/chat/${chat.id}$`));
});
