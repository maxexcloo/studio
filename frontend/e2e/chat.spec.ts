import { chatRuns, expect, isPhone, open, test, unique, upload } from "./fixtures";
import { pick } from "./helpers";
import {
  chatWithReply,
  createChat,
  log,
  messageBox,
  newChat,
  openChat,
  say,
  send,
  toTop,
  withActions,
} from "./helpers-chat";

test("Chat lists each model once by its readable name @shared", async ({ page }) => {
  // The fake Radiance lists a chat/ alias beside its chat model, as Radiance does.
  await newChat(page);
  const chip = page.getByRole("button", { name: "Fixture Chat", exact: true });
  await expect(chip).toBeVisible();
  const models = page.getByRole("menuitemradio");
  await expect(async () => {
    await chip.click({ timeout: 2_000 });
    await expect(models.first()).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(models).toHaveCount(1);
  await expect(page.getByRole("menuitemradio", { name: "Fixture Chat" })).toBeVisible();
});

test("New Chat starts on Studio's text model, not the first listed @shared", async ({ page }) => {
  // Radiance can list a chat-capable model ahead of Studio's text default, which the fake Radiance doesn't.
  await page.route("**/api/plugins/chat/models", async (route) => {
    const models = await (await route.fetch()).json();
    const upsampler = { id: "aaa-upsampler", name: "Aaa Upsampler", capabilities: { chat: true } };
    await route.fulfill({ json: { ...models, data: [upsampler, ...models.data] } });
  });
  await newChat(page);
  await expect(page.getByRole("button", { name: "Fixture Chat", exact: true })).toBeVisible();
});

test("A long chat marks where earlier messages fall outside the model's context @shared", async ({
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
  const mark = page.getByText("Earlier messages are outside this model's context", { exact: true });
  await expect
    .poll(async () => {
      await toTop(page);
      return mark.count();
    })
    .toBe(1);
  await mark.scrollIntoViewIfNeeded();
  await expect(mark).toBeVisible();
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
  await expect(chats.getByRole("button").filter({ hasText: `Try ${word} on toast.` })).toHaveCount(
    1,
  );
  await search.fill(`${word} nowhere`);
  await expect(chats.getByText("No chats match.", { exact: true })).toBeVisible();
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
    await expect(chats.getByRole("button", { name: new RegExp(`^${title} `) })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
});

test("Chat generates on the image model its composer picks @shared", async ({ page, request }) => {
  const { id, title } = await createChat(request, "Picked Model");
  await openChat(page, { id, title });
  const sent = async () => {
    await messageBox(page).fill("fixture:reply Noted.");
    const request = page.waitForRequest(`**/api/plugins/chat/conversations/${id}/messages`);
    await send(page).click();
    return (await request).postDataJSON().imageModel as string;
  };
  const before = await sent();
  await page
    .getByRole("group", { name: "Generation Models", exact: true })
    .getByRole("button")
    .click();
  const models = page.getByRole("dialog", { name: "Generation Models", exact: true });
  await models.locator('button[aria-pressed="false"]').first().click();
  const after = await sent();
  expect(after).not.toBe(before);
  await page.reload();
  expect(await sent()).toBe(after);
});

test("Chat looks at gallery images through Review Images @shared", async ({ page, request }) => {
  const id = await upload(request, `${unique("Review")}.png`, [90, 160, 60]);
  await openChat(page, await createChat(request, "Review"));
  await say(page, `fixture:tool review {"ids":[${id}]}`);
  // The call folds its arguments and what it found under its name and count.
  const call = log(page).getByText("Review Images", { exact: true });
  await expect(call).toBeVisible();
  await expect(log(page).getByText("1 Item", { exact: true })).toBeVisible();
  await expect(log(page).locator('[role="button"][data-id]:not([inert] *)')).toHaveCount(0);
  await call.click();
  await expect(log(page).getByText(String(id), { exact: true })).toBeVisible();
  await expect(log(page).locator('[role="button"][data-id]:not([inert] *)')).toHaveCount(1);
  // The fake model says how many images reached it.
  await expect(log(page).getByText(/^I see 1 image\./)).toBeVisible();
});

test("A chat's Show in Gallery leads to what it made", async ({ page, request }) => {
  const title = unique("Kite Ideas");
  const [first, second] = [unique("A red kite"), unique("A blue kite")];
  const id = await chatRuns(request, title, [first, second]);
  await openChat(page, { id, title });
  await page.getByRole("button", { name: "Chat Menu", exact: true }).click();
  await pick(page, "Show in Gallery");
  await expect(page).toHaveURL(/\/images$/);
  // Chat stays mounted beside the gallery with its own tiles.
  const tiles = page.locator('[role="button"][data-id]:not([role="log"] *, [inert] *)');
  await expect(tiles).toHaveCount(2);
});

test("A chat's Copy Chat Link copies its address @shared", async ({ context, page, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { id, title } = await createChat(request, "Linked");
  await openChat(page, { id, title });
  await page.getByRole("button", { name: "Chat Menu", exact: true }).click();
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
  await withActions(page, "1 Image");
  const actions = log(page).getByRole("toolbar", { name: "Result Actions", exact: true });
  for (const name of ["More Like This", "Run Again", "Edit", "Animate", "Upscale"])
    await expect(actions.getByRole("button", { name, exact: true })).toBeVisible();
  await actions.getByRole("button", { name: "More Actions", exact: true }).click();
  await pick(page, "Like");
  await actions.getByRole("button", { name: "More Actions", exact: true }).click();
  await expect(page.getByRole("menu").getByText("Undo Like", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const result = log(page).locator('[role="button"][data-id]:not([inert] *)');
  await result.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Animate", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Recreate", exact: true })).toBeVisible();
});

test("A generation's Open leads to what it made @shared", async ({ page, request }) => {
  const title = unique("Kite Turns");
  const id = await chatRuns(request, title, [unique("A red kite"), unique("A blue kite")]);
  await openChat(page, { id, title });
  const links = log(page).getByRole("button", { name: "Open", exact: true });
  await expect(links).toHaveCount(2);
  await links.first().click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.locator('[role="button"][data-id]:not([role="log"] *, [inert] *)')).toHaveCount(
    1,
  );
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
  const row = (title: string) => chats.getByRole("button", { name: new RegExp(`^${title} `) });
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

test("A chat row's Select starts selecting with that chat picked", async ({ page, request }) => {
  const { title } = await chatWithReply(request, "Pick Me", "Listed.");
  await open(page, "/chat");
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill(title);
  await page
    .getByRole("navigation", { name: "Chats", exact: true })
    .getByRole("button", { name: new RegExp(`^${title} `) })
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
  const { id, title } = await createChat(request, "Long Reply");
  await openChat(page, { id, title });
  const lines = Array.from({ length: 30 }, (_, line) => `Line ${line + 1} of a long answer.`);
  await say(page, `fixture:reply ${lines.join("\n\n")}`);
  const reply = await withActions(page, "Line 30 of a long answer.");
  await reply.getByRole("button", { name: "Copy", exact: true }).tap();
  await expect(reply.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
});
