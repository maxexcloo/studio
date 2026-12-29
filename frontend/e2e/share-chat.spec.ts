import { expect, isPhone, test } from "./fixtures";
import { pick } from "./helpers";
import { chatWithReply, headerMore, openChat } from "./helpers-chat";

test("Share makes a public page of a chat, and Revoke Link takes it down", async ({
  browser,
  context,
  page,
  request,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  const chat = await chatWithReply(request, "Shared", "Plant **wattles** in spring.");
  await openChat(page, chat);
  const more = headerMore(page, chat.title);
  await more.click();
  await pick(page, "Share…");
  await expect(page.getByRole("dialog")).toContainText("Anyone with the link can read this chat");
  const linkOf = async () => {
    const list = await (await request.get("/api/plugins/shares/chats")).json();
    return (list as { chatId: string }[]).find((l) => l.chatId === chat.id);
  };
  expect(await linkOf()).toBeUndefined();
  const made = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith(`/shares/chats/${chat.id}`),
  );
  await page.getByRole("dialog").getByRole("button", { name: "Share", exact: true }).click();
  const { url } = (await (await made).json()) as { url: string };
  const path = new URL(url).pathname;

  const visitor = await browser.newContext({ baseURL: process.env.STUDIO_URL });
  const shared = await visitor.newPage();
  await shared.goto(path);
  await expect(shared).toHaveTitle(`${chat.title} · Studio`);
  await expect(shared.getByRole("heading", { name: chat.title, level: 1 })).toBeVisible();
  await expect(shared.getByRole("article", { name: "Reply" }).locator("strong")).toHaveText(
    "wattles",
  );

  await more.click();
  const copyRow = page.getByRole("menu").getByText("Copy", { exact: true });
  await (isPhone(page) ? copyRow.tap() : copyRow.click());
  await expect(page.getByRole("menuitem", { name: "Chat Link", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Public Link", exact: true })).toBeVisible();
  // A phone's submenu takes its menu's place; phones tap so mouse hover doesn't reopen Copy.
  if (isPhone(page)) {
    await page.getByRole("menu").getByRole("button", { name: "Back", exact: true }).tap();
    await page.getByRole("menu").getByText("Revoke Link", { exact: true }).tap();
  } else {
    await pick(page, "Revoke Link");
  }
  await expect.poll(linkOf).toBeUndefined();
  expect((await shared.goto(path))!.status()).toBe(404);
  await more.click();
  await expect(page.getByRole("menuitem", { name: "Share…" })).toBeVisible();
  await visitor.close();
});
