// A dialog that asks shuts at once, rather than when Studio answers what it sent.
import type { Page } from "@playwright/test";

import { expect, open, test, unique } from "./fixtures";
import { chatWithReply, createChat, headerMore, openChat, withActions } from "./helpers-chat";

/** Holds every `method` request to `path`, refused once the test ends. */
async function holds(page: Page, method: string, path: string) {
  const asked = Promise.withResolvers<void>();
  const over = Promise.withResolvers<void>();
  await page.route(path, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    asked.resolve();
    await over.promise;
    await route.fulfill({ status: 400, json: { error: "Refused for now" } });
  });
  return { asked: asked.promise, refuse: () => over.resolve() };
}
/** The notice that says why, as the dialog has gone. */
const refusal = (page: Page) => page.getByText("Refused for now", { exact: true }).first();
const press = (page: Page, dialog: string, action: string) =>
  page
    .getByRole("dialog", { name: dialog, exact: true })
    .getByRole("button", { name: action, exact: true })
    .click();

test("Deleting a message shuts its dialog before Studio answers @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Message Gone", "To delete.");
  await openChat(page, chat);
  const held = await holds(page, "DELETE", `**/conversations/${chat.id}/messages/*`);
  const reply = await withActions(page, "To delete.");
  await reply.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await press(page, "Delete Message", "Delete");
  await held.asked;
  await expect(page.getByRole("dialog", { name: "Delete Message", exact: true })).toBeHidden();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
  await expect(reply).toBeVisible();
});

test("Text given to a dialog shuts it before Studio answers @shared", async ({ page, request }) => {
  const chat = await createChat(request, "Instructed");
  await openChat(page, chat);
  const held = await holds(page, "PUT", `**/api/plugins/chat/conversations/${chat.id}`);
  await page.getByRole("button", { name: "Chat Settings", exact: true }).click();
  await page.getByRole("button", { name: /^Standing Instructions…/ }).click();
  const dialog = page.getByRole("dialog", { name: "Standing Instructions", exact: true });
  await dialog.getByRole("textbox", { name: "Instructions" }).fill("Answer briefly.");
  await press(page, "Standing Instructions", "Save");
  await held.asked;
  await expect(dialog).toBeHidden();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
});

test("A chat's new name shuts its dialog, and a refusal says why @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Renamed");
  await openChat(page, chat);
  const held = await holds(page, "PUT", `**/api/plugins/chat/conversations/${chat.id}`);
  await headerMore(page, chat.title).click();
  await page.getByRole("menuitem", { name: "Rename…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Rename Chat", exact: true });
  await dialog.getByRole("textbox", { name: "Title" }).fill("Another Name");
  await press(page, "Rename Chat", "Rename");
  await held.asked;
  await expect(dialog).toBeHidden();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: chat.title, exact: true })).toBeVisible();
});

test("An action confirmed from a menu shuts its dialog before Studio answers @shared", async ({
  page,
  request,
}) => {
  const title = unique("Board Gone");
  const { id } = await (
    await request.post("/api/plugins/storyboard/storyboards", { data: { title } })
  ).json();
  await open(page, `/storyboard/${id}`);
  const held = await holds(page, "DELETE", `**/storyboards/${id}`);
  await page
    .getByRole("dialog", { name: "Storyboard", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await press(page, "Delete Storyboard", "Delete");
  await held.asked;
  await expect(page.getByRole("dialog", { name: "Delete Storyboard", exact: true })).toBeHidden();
  held.refuse();
  await expect(refusal(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
});
