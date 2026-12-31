import type { Page } from "@playwright/test";

import { expect, isPhone, open, test } from "./fixtures";
import { chatWithReply, createChat, log, messageBox, openChat, send } from "./helpers-chat";

type Models = { data: object[]; default: string; unavailable: boolean };

/**
 * Has the text models answer as Studio does while Radiance is out of reach, until `back` is called:
 * refused, or with `clouds` alone where the account has some.
 */
async function radianceDown(page: Page, clouds: { id: string; name: string }[] = []) {
  // Held back, the event stream can't bring another spec's New Chat draft, which the account shares.
  await page.route(/\/api\/events/, () => {});
  let down = true;
  await page.route("**/api/assistant/models", async (route) => {
    const listed = clouds.map((m) => ({ ...m, cloud: true, capabilities: {} }));
    if (down && !clouds.length)
      return route.fulfill({ status: 424, json: { error: "Radiance isn't answering" } });
    const models: Models = await (await route.fetch()).json();
    await route.fulfill({
      json: down
        ? { ...models, data: listed, default: "", unavailable: true }
        : { ...models, data: [...models.data, ...listed] },
    });
  });
  return { back: () => (down = false) };
}

const chip = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const notice = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });

test("A new chat opens while Radiance is out of reach, and sends once it answers", async ({
  page,
}) => {
  const radiance = await radianceDown(page);
  await open(page, "/chat/new");
  await expect(messageBox(page)).toBeVisible();
  await expect(notice(page, "Chat models are unavailable.").first()).toBeVisible();
  await messageBox(page).fill("Kept while waiting");
  await expect(send(page)).toBeDisabled();
  await expect(send(page)).toHaveAttribute("title", "Chat models are unavailable.");
  // The model picker and Chat Settings each still open.
  await chip(page, "Model").click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await expect(picker.getByText("Chat models are unavailable.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await chip(page, "Chat Settings").click();
  await expect(page.getByRole("dialog", { name: "Chat Settings", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  if (!isPhone(page)) {
    await messageBox(page).press("Enter");
    await expect(page.getByText("Chat models are unavailable.")).toHaveCount(2);
    await expect(messageBox(page)).toHaveValue("Kept while waiting");
  }
  radiance.back();
  await expect(chip(page, "Fixture Chat")).toBeVisible({ timeout: 40_000 });
  await expect(notice(page, "Chat models are unavailable.")).toHaveCount(0);
  await expect(messageBox(page)).toHaveValue("Kept while waiting");
  await send(page).click();
  await expect(page).not.toHaveURL(/\/chat\/new$/);
});

test("New Chat opens from a chat while Radiance is out of reach", async ({ page, request }) => {
  await radianceDown(page);
  await openChat(page, await createChat(request, "Out of Reach"));
  await expect(messageBox(page)).toBeVisible();
  await chip(page, "New Chat").first().click();
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
  await expect(messageBox(page)).toBeVisible();
  await expect(notice(page, "Chat models are unavailable.").first()).toBeVisible();
});

test("A new chat opens before the models are read", async ({ page }) => {
  // Never answered, as when Radiance's machine takes a while to refuse.
  await page.route("**/api/assistant/models", () => {});
  await open(page, "/chat/new");
  await messageBox(page).fill("Typed early");
  await expect(send(page)).toBeDisabled();
});

test("Cloud models are offered while Radiance is out of reach, and never chosen for a person", async ({
  page,
  request,
}) => {
  const radiance = await radianceDown(page, [{ id: "cloud/writer", name: "Cloud Writer" }]);
  // A chat on a model of Radiance's waits for it.
  await openChat(page, await createChat(request, "Local"));
  await expect(notice(page, "Only cloud models are available.").first()).toBeVisible();
  await messageBox(page).fill("Not for the cloud");
  await expect(chip(page, "Model")).toBeVisible();
  await expect(send(page)).toBeDisabled();
  await chip(page, "New Chat").first().click();
  await expect(page.getByRole("heading", { name: "New Chat", exact: true })).toBeVisible();
  await messageBox(page).fill("For the cloud");
  await expect(send(page)).toBeDisabled();
  await expect(send(page)).toHaveAttribute("title", "Choose a model to send this.");
  await chip(page, "Model").click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker.getByRole("button", { name: "Cloud Writer", exact: true }).click();
  await expect(chip(page, "Cloud Writer")).toBeVisible();
  await expect(send(page)).toBeEnabled();
  // The pick stays once Radiance's models are back beside it.
  radiance.back();
  await expect(notice(page, "Only cloud models are available.")).toHaveCount(0, {
    timeout: 40_000,
  });
  await expect(chip(page, "Cloud Writer")).toBeVisible();
  await expect(messageBox(page)).toHaveValue("For the cloud");
  await chip(page, "Cloud Writer").click();
  await expect(
    picker.getByRole("button", { name: "Fixture Chat", exact: true }).first(),
  ).toBeVisible();
});

test("A chat that couldn't load comes back once online or by Try Again, and gives way to another @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Unreached", "Here after all.");
  const other = await chatWithReply(request, "Reached", "Here already.");
  let refused = true;
  await page.route(`**/api/plugins/chat/conversations/${chat.id}?before=0`, (route) =>
    refused ? route.fulfill({ status: 400, json: { error: "Not now" } }) : route.fallback(),
  );
  const lost = page.getByText("Couldn't load this chat.", { exact: true });
  const back = log(page).getByText("Here after all.", { exact: true });
  await open(page, `/chat/${chat.id}`);
  await expect(lost).toBeVisible();
  await page.getByRole("link", { name: new RegExp(`^${other.title} `) }).click();
  await expect(log(page).getByText("Here already.", { exact: true })).toBeVisible();
  await expect(lost).toBeHidden();
  await page.goBack();
  await expect(lost).toBeVisible();
  refused = false;
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await expect(back).toBeVisible();
  refused = true;
  await page.reload();
  await expect(lost).toBeVisible();
  refused = false;
  await page.getByRole("button", { name: "Try Again", exact: true }).click();
  await expect(back).toBeVisible();
});

test("A chat that couldn't load leaves a phone its way back to the list @shared", async ({
  page,
  request,
}) => {
  const chat = await chatWithReply(request, "Lost Here", "Never read.");
  await page.route(`**/api/plugins/chat/conversations/${chat.id}?before=0`, (route) =>
    route.fulfill({ status: 400, json: { error: "Not now" } }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [id, says] of [
    [chat.id, "Couldn't load this chat."],
    ["00000000-0000-0000-0000-000000000000", "Chat Not Found"],
  ]) {
    await open(page, `/chat/${id}`);
    await expect(page.getByText(says!, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByRole("link", { name: new RegExp(`^${chat.title} `) })).toBeVisible();
  }
});
