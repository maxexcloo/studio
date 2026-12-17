import { expect, open, test, unique } from "./fixtures";
import { pick } from "./helpers";
import { chatWithReply } from "./helpers-chat";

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
  await row.click({ button: "right" });
  await pick(page, "Pin");
  await expect(pinned.getByRole("button", { name: new RegExp(`^${older.title} `) })).toBeVisible();
  await row.click({ button: "right" });
  await pick(page, "Unpin");
  await expect(pinned).toHaveCount(0);
  await expect(row).toBeVisible();
});
