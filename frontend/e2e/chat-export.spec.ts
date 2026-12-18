import { readFile } from "node:fs/promises";

import { expect, test } from "./fixtures";
import { pick } from "./helpers";
import { chatWithReply, openChat } from "./helpers-chat";

test("A chat exports as Markdown under who said what @shared", async ({ page, request }) => {
  const chat = await chatWithReply(request, "Exported", "Plant them in spring.");
  await openChat(page, chat);
  await page.getByRole("button", { name: "Chat Menu", exact: true }).click();
  const download = page.waitForEvent("download");
  await pick(page, "Export as Markdown");
  const file = await download;
  expect(file.suggestedFilename()).toBe(`${chat.title}.md`);
  const text = await readFile((await file.path())!, "utf8");
  expect(text).toContain(`# ${chat.title}`);
  expect(text).toContain("## You\n\nfixture:reply Plant them in spring.");
  expect(text).toContain("## Fixture Chat\n\nPlant them in spring.");
  // It made no pictures or videos, so it links to none.
  expect(text).not.toContain("Pictures and videos it made");
});
