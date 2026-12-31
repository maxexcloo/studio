import type { APIRequestContext, Locator, Page } from "@playwright/test";

import { chatRuns, expect, isPhone, open, test, unique, upload } from "./fixtures";
import {
  chooseView,
  closeViewer,
  pick,
  searchGallery,
  shown,
  viewButton,
  viewerReady,
} from "./helpers";
import {
  chatWithReply,
  createChat,
  headerMore,
  log,
  messageBox,
  openChat,
  say,
  send,
  toTop,
  withActions,
} from "./helpers-chat";

test("A long chat says how much room is left and marks where its summary, which can be corrected, starts @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Long");
  const messages = async () =>
    (
      (await (await request.get(`/api/plugins/chat/conversations/${id}`)).json()) as {
        messages: unknown[];
      }
    ).messages.length;
  // Six messages of about 3,750 tokens each, by the fake's count, overflow its chat model's
  // 32,768-token context.
  for (const turn of [1, 2, 3, 4, 5, 6]) {
    await request.post(`/api/plugins/chat/conversations/${id}/messages`, {
      data: { content: `Part ${turn} ${"words ".repeat(2500)}` },
    });
    await expect.poll(messages).toBe(turn * 2);
  }
  await openChat(page, { id, title });
  // A chat opens on its newest messages; earlier ones, and the mark, mount on the way up.
  const mark = page.getByRole("button", { name: "Earlier messages are summarised", exact: true });
  await expect
    .poll(async () => {
      await toTop(page);
      return mark.count();
    })
    .toBe(1);
  await mark.scrollIntoViewIfNeeded();
  await expect(mark).toBeVisible();
  // An earlier message skips its rendering while off screen; the newest always draw.
  const rows = page.locator("[data-message]");
  const skips = (row: typeof rows) =>
    row.evaluate((el) => getComputedStyle(el).contentVisibility === "auto");
  await expect.poll(() => skips(rows.first())).toBe(true);
  expect(await skips(rows.last())).toBe(false);
  await mark.click();
  const dialog = page.getByRole("dialog", { name: "Summary of Earlier Messages", exact: true });
  await dialog.getByRole("textbox", { name: "Summary", exact: true }).fill("They want red herons.");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Chat Settings", exact: true }).click();
  const room = page.getByRole("group", { name: "Room", exact: true });
  await expect(room.getByText("0%", { exact: true })).toBeVisible();
  await expect(room.getByRole("button", { name: /They want red herons\./ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Continue in New Chat", exact: true }).click();
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(
    page.getByRole("button", { name: `Remove Summary of ${title}`, exact: true }),
  ).toBeVisible();
});

test("Chat search finds a chat by what its reply said @shared", async ({ page, request }) => {
  const word = unique("Marmalade").replace(/\W/g, "");
  const found = await chatWithReply(request, "Breakfast", `Try ${word} on toast.`);

  await open(page, "/chat");
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  const search = page.getByRole("textbox", { name: "Search Chats", exact: true });
  await search.fill(word.toLowerCase());
  await expect(chats.getByText(found.title, { exact: true })).toBeVisible();
  // A row shows its chat's last line.
  await expect(chats.getByRole("link").filter({ hasText: `Try ${word} on toast.` })).toHaveCount(1);
  await search.fill(`${word} nowhere`);
  await expect(chats.getByText("No Matches", { exact: true })).toBeVisible();
});

test("The chat list stays beside the thread on desktop and opens it over the list on phones", async ({
  page,
  request,
}) => {
  const { id, title } = await chatWithReply(request, unique("Sidebar"), "Listed.");
  await openChat(page, { id, title });
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  if (page.viewportSize()!.width < 600) {
    // The list waits beside the open chat, off screen.
    await expect(chats).not.toBeInViewport();
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(chats).toBeInViewport();
  } else {
    await expect(chats.getByRole("link", { name: new RegExp(`^${title} `) })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
});

test("The message box offers only Model, Attach, Characters, Chat Settings and Send, in that order @shared", async ({
  page,
  request,
}) => {
  await openChat(page, await createChat(request, "Plain Box"));
  const box = page.locator("form").filter({ has: messageBox(page) });
  await expect(box.getByRole("button")).toHaveCount(5);
  await expect(box.getByRole("button").nth(0)).toHaveAccessibleName(/^Fixture Chat/);
  await expect(box.getByRole("button").nth(1)).toHaveAccessibleName("Attach Files");
  await expect(box.getByRole("button").nth(2)).toHaveAccessibleName("Characters");
  await expect(box.getByRole("button").nth(3)).toHaveAccessibleName("Chat Settings");
  await expect(send(page)).toBeVisible();
});

test("Chat looks at gallery images through Look at Images @shared", async ({ page, request }) => {
  const id = await upload(request, `${unique("Review")}.png`, [90, 160, 60]);
  await openChat(page, await createChat(request, "Review"));
  await say(page, `fixture:tool review {"ids":[${id}]}`);
  // The call folds its arguments and what it found under its name and count.
  const call = log(page).getByText("Look at Images", { exact: true });
  await expect(call).toBeVisible();
  await expect(log(page).getByText("1 Item", { exact: true })).toBeVisible();
  await expect(log(page).locator(`a[data-id]${shown}`)).toHaveCount(0);
  await call.click();
  // In its own card: an ID is a small number, which a count or a time elsewhere can show too.
  const fold = log(page).locator("details", {
    has: page.getByText("Look at Images", { exact: true }),
  });
  await expect(fold.getByText(String(id), { exact: true })).toBeVisible();
  await expect(log(page).locator(`a[data-id]${shown}`)).toHaveCount(1);
  // The fake model says how many images reached it.
  await expect(log(page).getByText(/^I see 1 image\./)).toBeVisible();
  // Reopened, the chat sends only what was found's IDs, and the card reads them when unfolded.
  await page.reload();
  await log(page).getByText("Look at Images", { exact: true }).click();
  await expect(log(page).locator(`a[data-id]${shown}`)).toHaveCount(1);
});

test("A chat's Show in Gallery leads to what it made", async ({ page, request }) => {
  const title = unique("Kite Ideas");
  const [first, second] = [unique("A red kite"), unique("A blue kite")];
  const id = await chatRuns(request, title, [first, second]);
  await openChat(page, { id, title });
  await headerMore(page, title).click();
  await expect(page.getByRole("menuitem", { name: "Show in Gallery" })).toContainText("2");
  await pick(page, "Show in Gallery");
  await expect(page).toHaveURL(/\/images$/);
  // Chat stays mounted beside the gallery with its own tiles.
  const tiles = page.locator(`a[data-id]:not([role="log"] *)${shown}`);
  await expect(tiles).toHaveCount(2);
});

test("A reply's Show in Gallery narrows to its turn, its chip widens to the chat, and Chats lists the chat @shared", async ({
  page,
  request,
}) => {
  const title = unique("Kite Turns");
  const [first, second] = [unique("Grey Kite"), unique("Pink Kite")];
  const id = await chatRuns(request, title, [first, second]);
  await openChat(page, { id, title });
  const reply = log(page).locator("[data-message]").last();
  await reply.hover();
  await reply.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Show in Gallery" })).toContainText("1");
  await pick(page, "Show in Gallery");
  await expect(page).toHaveURL(/\/images$/);
  const tiles = page.locator(`a[data-id]:not([role="log"] *)${shown}`);
  await expect(tiles).toHaveCount(1);
  // Narrowed from elsewhere, the gallery leads its chips with a way back.
  await expect(page.getByRole("button", { name: "Back", exact: true })).toBeVisible();
  // The run's chip lists the chat's runs, and widens to the whole chat.
  await page.getByRole("button", { name: `Run: ${second}`, exact: true }).click();
  await expect(page.getByRole("menuitemradio", { name: first })).toBeVisible();
  await pick(page, "Whole Chat");
  await page.keyboard.press("Escape");
  await expect(tiles).toHaveCount(2);
  await page.getByRole("button", { name: `Remove Chat: ${title}`, exact: true }).click();

  await chooseView(page, "Chats");
  // The chat folds into its newest result, which deals out in place the chat's results the search
  // finds.
  await searchGallery(page, second);
  await expect(tiles).toHaveCount(1);
  await expect(tiles.getByLabel("2 Items", { exact: true })).toBeVisible();
  await tiles.click();
  await expect(tiles).toHaveAttribute("aria-expanded", "true");
  await expect(viewButton(page)).toHaveAccessibleName(/^Chats/);
});

test("A chat attaches to a project from its menu, and the project lists it with Remove @shared", async ({
  page,
  request,
  seeded,
}) => {
  const { id, title } = await createChat(request, "Attached");
  await openChat(page, { id, title });
  await page.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Dream Project");
  await page.getByRole("menuitemradio", { name: "Coastal Light", exact: true }).click();

  await open(page, `/dream-settings/projects?project=${seeded.project}`);
  const sheet = page.getByRole("dialog", { name: "Coastal Light", exact: true });
  const link = sheet.getByRole("link", { name: title, exact: true });
  await expect(link).toBeVisible();
  await link.locator("..").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(link).toHaveCount(0);
});

test("A chat's Copy Chat Link copies its address @shared", async ({ context, page, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { id, title } = await createChat(request, "Linked");
  await openChat(page, { id, title });
  await page.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Copy Chat Link");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(new URL(`/chat/${id}`, page.url()).href);
});

test("A chat result's card shows its actions, and its tile opens the gallery's item menu", async ({
  page,
  request,
}) => {
  const title = unique("Kite Tweaks");
  const id = await chatRuns(request, title, [unique("A green kite")]);
  await openChat(page, { id, title });
  // A result's actions show with its message's, on hover or once it's tapped.
  await withActions(page, "Generated 1 Image");
  const actions = log(page).getByRole("toolbar", { name: "Result Actions", exact: true });
  for (const name of ["Animate", "Edit", "Recreate", "Upscale"])
    await expect(actions.getByRole("button", { name, exact: true })).toBeVisible();
  // The row stays shown while one of its menus is open, with the pointer on the menu.
  await actions.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem").first().hover();
  await expect(actions.locator("..")).toHaveCSS("opacity", "1");
  await page.keyboard.press("Escape");
  await actions.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Like");
  await actions.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menu").getByText("Undo Like", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const result = log(page).locator(`a[data-id]${shown}`);
  await result.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Animate", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Recreate", exact: true })).toBeVisible();
});

test("A chat result card's Animate runs on all its images, or those liked, in one request @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Kite Clips");
  const call = JSON.stringify({
    prompt: unique("A kite pair"),
    models: ["fixture-image"],
    count: 2,
  });
  await request.post(`/api/plugins/chat/conversations/${id}/messages`, {
    data: { content: `fixture:tool generate ${call}` },
  });
  const sent: number[][] = [];
  await page.route("**/api/assistant/animate", (route) => {
    sent.push(route.request().postDataJSON().ids);
    return route.fulfill({ json: { prompts: [], jobs: [] } });
  });
  await openChat(page, { id, title });
  await withActions(page, "Generated 2 Images");
  const actions = log(page).getByRole("toolbar", { name: "Result Actions", exact: true });
  await actions.getByRole("button", { name: "Animate", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Animate Liked" })).toBeDisabled();
  await page.getByRole("menuitem", { name: "More in Animate All", exact: true }).click();
  await page
    .getByRole("menu", { name: "Animate All" })
    .getByRole("menuitem", { name: "More in Action & Story", exact: true })
    .click();
  await pick(page, "Come Alive");
  await expect.poll(() => sent.map((ids) => ids.length)).toEqual([2]);
  // Its label runs on them all at once.
  await actions.getByRole("button", { name: "Animate", exact: true }).click();
  await pick(page, "Animate All");
  await expect.poll(() => sent.map((ids) => ids.length)).toEqual([2, 2]);
});

test("A chat result's tile shows its rating only once it has one, and takes F and D while focused", async ({
  page,
  request,
}) => {
  const title = unique("Kite Marks");
  const id = await chatRuns(request, title, [unique("A yellow kite")]);
  await openChat(page, { id, title });
  const result = log(page).locator(`a[data-id]${shown}`);
  await result.hover();
  await expect(result.getByRole("button", { name: "Like", exact: true })).toBeHidden();
  await result.focus();
  await page.keyboard.press("d");
  await expect(result.getByRole("button", { name: "Undo Dislike", exact: true })).toBeVisible();
  await expect(result.getByRole("button", { name: "Like", exact: true })).toBeHidden();
  await page.keyboard.press("f");
  await expect(result.getByRole("button", { name: "Undo Like", exact: true })).toBeVisible();
});

test("The viewer steps from a chat result on through the chat's other results", async ({
  page,
  request,
}) => {
  const title = unique("Kite Steps");
  const id = await chatRuns(request, title, [unique("A grey kite"), unique("A white kite")]);
  await openChat(page, { id, title });
  const tiles = log(page).locator(`a[data-id]${shown}`);
  await expect(tiles).toHaveCount(2);
  const [first, second] = await tiles.evaluateAll((all) =>
    all.map((t) => t.getAttribute("data-id")),
  );
  await tiles.first().click();
  await expect(page).toHaveURL(new RegExp(`/images/${first}\\?`));
  // The other turn's result is next, though its card is another.
  await viewerReady(page);
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(new RegExp(`/images/${second}\\?`));
});

/** Presses `what`, has a reply far taller than the chat arrive below it, then lets go. */
async function pressThrough(page: Page, request: APIRequestContext, id: string, what: Locator) {
  const messages = log(page).locator("[data-message]");
  const before = await messages.count();
  await what.hover();
  await page.mouse.down();
  const lines = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}.`).join("\n\n");
  await request.post(`/api/plugins/chat/conversations/${id}/messages`, {
    data: { content: `fixture:reply ${lines}` },
  });
  await expect(messages).toHaveCount(before + 2);
  await expect(log(page)).not.toHaveAttribute("aria-busy", "true");
  await expect(what).toBeInViewport();
  await page.mouse.up();
}

test("A chat result pressed as a reply grows below it still opens", async ({ page, request }) => {
  const title = unique("Kite Press");
  const id = await chatRuns(request, title, [unique("A green kite")]);
  await openChat(page, { id, title });
  const result = log(page).locator(`a[data-id]${shown}`);
  const made = await result.getAttribute("data-id");
  await pressThrough(page, request, id, result);
  await expect(page).toHaveURL(new RegExp(`/images/${made}\\?`));
  // Going back returns to the picture.
  await closeViewer(page, new RegExp(`^[^?]*/chat/${id}$`));
  await expect(result).toBeInViewport();
});

test("A chat pressed as a reply grows goes on to its end once let go", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Kite Hold");
  await openChat(page, { id, title });
  await say(page, "fixture:reply A short answer.");
  const answer = await withActions(page, "A short answer.");
  await pressThrough(page, request, id, answer.getByText("A short answer.", { exact: true }));
  await expect(
    log(page).locator("[data-message]").last().getByText("Line 60.", { exact: true }),
  ).toBeInViewport();
});

test("A generation's Open leads to what it made @shared", async ({ page, request }) => {
  const title = unique("Kite Turns");
  const id = await chatRuns(request, title, [unique("A red kite"), unique("A blue kite")]);
  await openChat(page, { id, title });
  const links = log(page).getByRole("button", { name: "Open", exact: true });
  await expect(links).toHaveCount(2);
  await links.first().click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.locator(`a[data-id]:not([role="log"] *)${shown}`)).toHaveCount(1);
});

test("Selecting chats deletes them together, and chats with no messages aren't listed @shared", async ({
  page,
  request,
}) => {
  const [a, b, kept] = await Promise.all(
    ["Bulk A", "Bulk B", "Bulk Keep"].map((p) => chatWithReply(request, p, "Listed.")),
  );
  const empty = await createChat(request, "Bulk Empty");
  await open(page, "/chat");
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  // A row is a link, and a button that picks it while selecting.
  const row = (title: string) =>
    chats
      .getByRole("link", { name: new RegExp(`^${title} `) })
      .or(chats.getByRole("button", { name: new RegExp(`^${title} `) }));
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill("Bulk");
  await expect(row(kept.title)).toBeVisible();
  await expect(row(empty.title)).toHaveCount(0);
  // A row's menu opens on a right-click, or a hold on a phone.
  await row(a.title).click({ button: "right" });
  await pick(page, "Select");
  await row(b.title).click();
  await expect(page.getByText("2 Selected")).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete 2 Chats", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(row(a.title)).toHaveCount(0);
  await expect(row(b.title)).toHaveCount(0);
  await expect(row(kept.title)).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Selection" })).toHaveCount(0);
});

test("Deleted chats leave the list before Studio answers, and one refused comes back @shared", async ({
  page,
  request,
}) => {
  const open = await chatWithReply(request, "Deleted Open", "One");
  const pair = [
    await chatWithReply(request, "Deleted Pair", "Two"),
    await chatWithReply(request, "Deleted Pair", "Three"),
  ];
  const kept = await chatWithReply(request, "Refused Delete", "Four");
  const answer = Promise.withResolvers<void>();
  const deletes: string[] = [];
  await page.route("**/api/plugins/chat/conversations/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
    deletes.push(id);
    await answer.promise;
    if (id === kept.id) return route.fulfill({ status: 500, json: { error: "Refused for now" } });
    await route.fallback();
  });
  await openChat(page, open);
  const list = page.getByRole("navigation", { name: "Chats", exact: true });
  const row = (chat: { title: string }) =>
    list.locator("[data-chat]").filter({ hasText: chat.title });
  const dialog = page.getByRole("dialog", { name: /^Delete / });
  const confirm = () => dialog.getByRole("button", { name: "Delete", exact: true }).click();
  const deleteOne = async (chat: { title: string }) => {
    await row(chat).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await confirm();
    await expect(dialog).toBeHidden();
    await expect(row(chat)).toBeHidden();
  };
  await deleteOne(open);
  await deleteOne(kept);
  await row(pair[0]!).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Select", exact: true }).click();
  await row(pair[1]!).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await confirm();
  await expect(dialog).toBeHidden();
  for (const chat of pair) await expect(row(chat)).toBeHidden();
  answer.resolve();
  await expect(row(kept)).toBeVisible();
  for (const chat of [open, ...pair]) await expect(row(chat)).toBeHidden();
  expect(deletes.toSorted()).toEqual([open, ...pair, kept].map((c) => c.id).toSorted());
});

test("A chat row's Select starts selecting with that chat picked", async ({ page, request }) => {
  const { title } = await chatWithReply(request, "Pick Me", "Listed.");
  await open(page, "/chat");
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill(title);
  await page
    .getByRole("navigation", { name: "Chats", exact: true })
    .getByRole("link", { name: new RegExp(`^${title} `) })
    .click({ button: "right" });
  await pick(page, "Select");
  await expect(page.getByText("1 Selected")).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Chats", exact: true })
      .getByRole("button", { name: new RegExp(`^${title} `), pressed: true }),
  ).toBeVisible();
});

test("Messages sent during a reply wait for it, and Stop leaves them to run next", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Queue");
  await openChat(page, { id, title });
  const messages = log(page);
  await say(page, "fixture:hold Working");
  await expect(messages.getByText("Working", { exact: true })).toBeVisible();
  await say(page, "fixture:reply Queued answer.");
  await say(page, "fixture:reply Dropped answer.");
  const remove = messages.getByRole("button", { name: "Remove", exact: true });
  await expect(remove).toHaveCount(2);
  await expect(messages.getByRole("button", { name: "Steer", exact: true })).toHaveCount(2);
  await remove.last().click();
  await expect(remove).toHaveCount(1);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(messages.getByText("Queued answer.", { exact: true })).toBeVisible();
  await expect(remove).toHaveCount(0);
  await expect(messages.getByText("Dropped answer.")).toHaveCount(0);
});

test("On a phone, a long reply's actions stay in reach once it is tapped", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Phones type with the keyboard over the thread.");
  // Browsers under test refuse the clipboard without a grant, which WebKit can't be given.
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} } }),
  );
  const { id, title } = await createChat(request, "Long Reply");
  await openChat(page, { id, title });
  const lines = Array.from({ length: 30 }, (_, line) => `Line ${line + 1} of a long answer.`);
  await say(page, `fixture:reply ${lines.join("\n\n")}`);
  const reply = await withActions(page, "Line 30 of a long answer.");
  await reply.getByRole("button", { name: "Copy", exact: true }).tap();
  await expect(reply.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
});

test("Chat's and Create's composers share one width @shared", async ({ page, request }) => {
  await open(page, "/create");
  const create = (await page.getByRole("form", { name: "Composer", exact: true }).boundingBox())!;
  await openChat(page, await createChat(request, "Composer width"));
  const chat = await messageBox(page).evaluate(
    (e) => e.closest("form > div")!.getBoundingClientRect().width,
  );
  expect(Math.round(chat)).toBe(Math.round(create.width));
});

test("On a slow connection a chat's pictures show and open before their records arrive, and the viewer quietly says it is still loading", async ({
  page,
  request,
}) => {
  const title = unique("Kite Slow");
  const id = await chatRuns(request, title, [unique("A slow kite")]);
  // Items' records hang until let go; their pictures come straight away.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/media(\?|\/\d+(\?|$)|\/\d+\/file\?size=display)/, async (route) => {
    await held;
    await route.fallback();
  });
  await openChat(page, { id, title });
  const tile = log(page).locator("a[data-id]");
  await expect(tile.locator("img")).toHaveJSProperty("complete", true);
  expect(
    await tile.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth),
  ).toBeGreaterThan(0);
  // The tap answers at once, the viewer opening on its thumbnail.
  const item = await tile.getAttribute("data-id");
  await tile.click();
  await expect(page).toHaveURL(new RegExp(`/images/${item}\\?`));
  await expect(page.locator(".pswp img").first()).toBeVisible();
  const sign = page.getByRole("status", { name: "Loading", exact: true });
  await expect(sign).toBeVisible();
  release();
  await viewerReady(page);
  await expect(sign).toHaveCount(0);
});
