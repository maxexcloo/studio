import { expect, isPhone, open, test, unique } from "./fixtures";
import { pick, tab } from "./helpers";
import { chatWithReply, messageBox } from "./helpers-chat";
import {
  backToTrails,
  freshTrail,
  openFromList,
  pictures,
  row,
  rowMenu,
  send,
  trailList,
} from "./helpers-iterate";

test("Chats and Iterate sessions share a list, each says which it is, and either lists alone", async ({
  page,
  request,
}) => {
  const tag = unique("Together").replace(/\W/g, "");
  const chat = await chatWithReply(request, `${tag} Chat`, "Listed.");
  await freshTrail(page);
  const session = `${tag} kettle`;
  await send(page, session);
  await expect(pictures(page, session)).toHaveCount(1, { timeout: 15_000 });
  if (isPhone(page)) await backToTrails(page);
  const list = trailList(page);
  // Iterate's old address listed its sessions alone, a choice the list keeps.
  const show = (from: string, to: string) =>
    list
      .getByRole("button", { name: from, exact: true })
      .click()
      .then(() => pick(page, to));
  await show("Iterate", "All");
  await list.getByRole("textbox", { name: "Search Chats", exact: true }).fill(tag);
  const chats = list.locator("[data-chat]"),
    sessions = list.locator("[data-trail]");
  await expect(chats).toHaveCount(1);
  await expect(sessions).toHaveCount(1);
  await expect(sessions).toContainText("Iterate · 1 Step");
  // The newest of the two leads.
  await expect(list.getByRole("navigation").getByRole("link").first()).toContainText(session, {
    ignoreCase: true,
  });
  await show("All", "Chats");
  await expect(sessions).toHaveCount(0);
  await expect(chats).toHaveCount(1);
  await show("Chats", "Iterate");
  await expect(chats).toHaveCount(0);
  await expect(sessions).toHaveCount(1);
  await show("Iterate", "All");
  // Each opens its own screen, and the tab comes back to the one open.
  await openFromList(page, session);
  await expect(pictures(page, session)).toHaveCount(1);
  await expect(page).toHaveURL(/\/iterate\/[\da-f-]{36}$/);
  await tab(page, "Images").click();
  await tab(page, "Chat").click();
  await expect(pictures(page, session)).toHaveCount(1);
  if (isPhone(page)) await backToTrails(page);
  // The list keeps the search that found the session, which leaves the chat out.
  await list.getByRole("textbox", { name: "Search Chats", exact: true }).fill(tag);
  await chats.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/chat/${chat.id}$`));
  await expect(messageBox(page)).toBeVisible();
  await expect(page.getByRole("region", { name: "Iterate", exact: true })).toBeHidden();
});

test("A chat and a session ticked together are deleted together", async ({ page, request }) => {
  const tag = unique("Ticked").replace(/\W/g, "");
  await chatWithReply(request, `${tag} Chat`, "Listed.");
  await freshTrail(page);
  const session = `${tag} jug`;
  await send(page, session);
  await expect(pictures(page, session)).toHaveCount(1, { timeout: 15_000 });
  await open(page, "/chat");
  if (isPhone(page)) await expect(trailList(page)).toBeVisible();
  const list = trailList(page);
  await list.getByRole("button", { name: "Iterate", exact: true }).click();
  await pick(page, "All");
  await list.getByRole("textbox", { name: "Search Chats", exact: true }).fill(tag);
  // The search is in, so what is ticked next is this spec's own.
  await expect(list.locator("[data-chat]")).toHaveCount(1);
  await rowMenu(page, session);
  await pick(page, "Select");
  await list.locator("[data-chat]").getByRole("button").first().click();
  const both = list.getByText("2 Selected", { exact: true });
  await expect(both).toBeVisible();
  // One a search leaves out isn't counted, as Delete would leave it alone, and is ticked still after.
  const search = list.getByRole("textbox", { name: "Search Chats", exact: true });
  await search.fill(session);
  await expect(list.getByText("1 Selected", { exact: true })).toBeVisible();
  await search.fill(tag);
  await expect(both).toBeVisible();
  await list.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Delete 1 Chat & 1 Session", exact: true });
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(list.locator("[data-chat]")).toHaveCount(0);
  await expect(row(page, session)).toHaveCount(0, { timeout: 15_000 });
});
