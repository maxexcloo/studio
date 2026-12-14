import { chatRuns, expect, open, solidPng, test, unique, upload } from "./fixtures";
import { pick } from "./helpers";
import { createChat, log, messageBox, newChat, openChat, say, send } from "./helpers-chat";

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
  await openChat(page, title);
  await expect(
    page.getByText("Earlier messages are outside this model's context", { exact: true }),
  ).toBeVisible();
});

test("Chat search finds a chat by what its reply said @shared", async ({ page, request }) => {
  const word = unique("Marmalade").replace(/\W/g, "");
  const found = await createChat(request, "Breakfast");
  await createChat(request, "Lunch");
  await request.post(`/api/plugins/chat/conversations/${found.id}/messages`, {
    data: { content: `fixture:reply Try ${word} on toast.` },
  });
  await expect
    .poll(async () => {
      const thread = await (
        await request.get(`/api/plugins/chat/conversations/${found.id}`)
      ).json();
      return (thread as { messages: { role: string }[] }).messages.at(-1)?.role;
    })
    .toBe("assistant");

  await open(page, "/chat");
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  const search = page.getByRole("textbox", { name: "Search Chats", exact: true });
  await search.fill(word.toLowerCase());
  await expect(chats.getByText(found.title, { exact: true })).toBeVisible();
  await expect(chats.getByRole("button").filter({ hasText: /Fixture Chat$/ })).toHaveCount(1);
  await search.fill(`${word} nowhere`);
  await expect(chats.getByText("No matches.", { exact: true })).toBeVisible();
});

test("The chat list stays beside the thread on desktop and opens it over the list on phones", async ({
  page,
  request,
}) => {
  const { title } = await createChat(request, unique("Sidebar"));
  await openChat(page, title);
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  if (page.viewportSize()!.width < 600) {
    await expect(chats).toBeHidden();
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(chats).toBeVisible();
  } else {
    await expect(chats.getByRole("button", { name: new RegExp(`^${title} \\d`) })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
});

test("Typing @ in a chat message offers saved people and Enter picks one, not Send @shared", async ({
  page,
  request,
}) => {
  const name = unique("Wren").replace(" ", "");
  const saved = await request.put(
    `/api/plugins/library/items/people/${name.toLowerCase().replace(/\W+/g, "-")}`,
    { data: { data: { referenceIds: [] }, description: "Short grey hair", name, version: 0 } },
  );
  expect(saved.ok()).toBe(true);
  await newChat(page);
  const message = messageBox(page);
  await message.pressSequentially(`Draw @${name.slice(0, 7)}`);
  const people = page.getByRole("listbox", { name: "People", exact: true });
  await expect(people.getByRole("option")).toHaveCount(1);
  await expect(people.getByRole("option")).toContainText("Short grey hair");
  await message.press("Enter");
  await expect(people).toBeHidden();
  await expect(message).toHaveValue(`Draw @${name} `);
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
});

// Parity gap: Attach Files opens no file chooser in CI.
test.fixme("Images attached to a chat message reach a model that reads them", async ({ page }) => {
  await newChat(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach Files", exact: true }).click();
  await (
    await chooser
  ).setFiles([
    { name: "red.png", mimeType: "image/png", buffer: solidPng(48, 32, [200, 40, 40]) },
    { name: "blue.png", mimeType: "image/png", buffer: solidPng(32, 48, [40, 40, 200]) },
  ]);
  await expect(page.getByRole("button", { name: "Remove blue.png", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove blue.png", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove blue.png", exact: true })).toHaveCount(0);

  await say(page, "What is this?");
  await expect(page.getByText(/^I see 1 image\./)).toBeVisible();
  await log(page).getByRole("button", { name: "Open Image", exact: true }).click();
  await expect(page).toHaveURL(/\/images\/\d+$/);
});

// Parity gap: Attach Files opens no file chooser in CI.
test.fixme("A text file attached to a chat message goes into it as a fenced block", async ({
  page,
}) => {
  await newChat(page);
  await messageBox(page).fill("Summarise this.");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach Files", exact: true }).click();
  await (
    await chooser
  ).setFiles({ name: "shots.md", mimeType: "text/markdown", buffer: Buffer.from("# Shots\n") });
  await expect(page.getByRole("button", { name: "Remove shots.md", exact: true })).toBeVisible();
  await send(page).click();
  await expect(
    log(page).getByText("A deterministic Studio fixture reply.", { exact: true }),
  ).toBeVisible();
  await expect(log(page).getByText("# Shots")).toBeVisible();
});

// Parity gap: an attached text file is added when sent rather than shown in the message box, and a
// file that is neither text nor an image is not refused.
test.fixme("A file that is neither text nor an image is refused", async ({ page }) => {
  await newChat(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach Files", exact: true }).click();
  await (
    await chooser
  ).setFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from([0, 1, 2]) });
  await expect(page.getByText("notes.txt isn't a text file or an image.")).toBeVisible();
});

test("Chat generates on the image model its composer picks @shared", async ({ page, request }) => {
  const { id, title } = await createChat(request, "Picked Model");
  await openChat(page, title);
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
  const { title } = await createChat(request, "Review");
  await openChat(page, title);
  await say(page, `fixture:tool review {"ids":[${id}]}`);
  await expect(log(page).getByText("Review Images", { exact: true })).toBeVisible();
  await expect(log(page).locator('[role="button"][data-id]')).toHaveCount(1);
  // The fake model says how many images reached it.
  await expect(log(page).getByText(/^I see 1 image\./)).toBeVisible();
});

test("A chat's Results From This Chat lead to what it made", async ({ page, request }) => {
  const title = unique("Kite Ideas");
  const [first, second] = [unique("A red kite"), unique("A blue kite")];
  await chatRuns(request, title, [first, second]);
  await openChat(page, title);
  await page.getByRole("button", { name: "Chat Menu", exact: true }).click();
  await pick(page, "Results From This Chat");
  await expect(page).toHaveURL(/\/images$/);
  // Chat stays mounted beside the gallery with its own tiles.
  const tiles = page.locator('[role="button"][data-id]:not([role="log"] *)');
  await expect(tiles).toHaveCount(2);
});

test("A chat result's card shows its actions, and its tile opens the gallery's item menu", async ({
  page,
  request,
}) => {
  const title = unique("Kite Tweaks");
  await chatRuns(request, title, [unique("A green kite")]);
  await openChat(page, title);
  const actions = log(page).getByRole("toolbar", { name: "Result Actions", exact: true });
  for (const name of ["More Like This", "Run Again", "Edit", "Animate", "Upscale"])
    await expect(actions.getByRole("button", { name, exact: true })).toBeVisible();
  await actions.getByRole("button", { name: "More Actions", exact: true }).click();
  await pick(page, "Like");
  await actions.getByRole("button", { name: "More Actions", exact: true }).click();
  await expect(page.getByRole("menu").getByText("Unlike", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const result = log(page).locator('[role="button"][data-id]');
  await result.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Animate", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Recreate", exact: true })).toBeVisible();
});

// Parity gap: a chat turn has no Show in Gallery link that narrows to that turn's results.
test.fixme("A chat turn's Show in Gallery leads to what it made @shared", async ({
  page,
  request,
}) => {
  const title = unique("Kite Turns");
  await chatRuns(request, title, [unique("A red kite"), unique("A blue kite")]);
  await openChat(page, title);
  await expect(page.getByRole("link", { name: "Show in Gallery (1)", exact: true })).toHaveCount(2);
});

test("Selecting chats deletes them together @shared", async ({ page, request }) => {
  const [a, b, kept] = await Promise.all(
    ["Bulk A", "Bulk B", "Bulk Keep"].map((p) => createChat(request, p)),
  );
  await open(page, "/chat");
  const chats = page.getByRole("navigation", { name: "Chats", exact: true });
  // A row's name ends in its time or day, after Unread when new; its menu button's ends in Menu.
  const row = (title: string) =>
    chats.getByRole("button", { name: new RegExp(`^${title} (Unread )?\\d`) });
  await page.getByRole("textbox", { name: "Search Chats", exact: true }).fill("Bulk");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await row(a.title).click();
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

test("Messages sent during a reply wait for it, and Stop leaves them to run next", async ({
  page,
  request,
}) => {
  const { title } = await createChat(request, "Queue");
  await openChat(page, title);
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
