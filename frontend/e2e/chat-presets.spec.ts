import type { Page } from "@playwright/test";

import { expect, open, test } from "./fixtures";
import { createChat, messageBox, newChat, openChat, send } from "./helpers-chat";

const presets = [
  {
    name: "Brief Helper",
    model: "second-chat",
    thinking: "high",
    instructions: "Answer in one line.",
    variety: "low",
    servers: ["fixture-server"],
  },
  { name: "Unreviewed Helper", model: "new-chat", instructions: "Answer politely." },
  { name: "Gone Helper", model: "gone-chat", instructions: "Answer politely." },
];

/**
 * Gives a page presets of its own, so the account's stay as they are for the other specs, and two
 * more chat models, one unreviewed. Held back, the event stream can't bring what other specs save.
 */
async function ownPresets(page: Page) {
  let saved: Record<string, unknown> = { chatModel: "fixture-chat", chatPresets: presets };
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/preferences", (route) => {
    if (route.request().method() === "PATCH")
      saved = { ...saved, ...route.request().postDataJSON() };
    return route.fulfill({ json: saved });
  });
  await page.route("**/api/plugins/chat/models", async (route) => {
    const models = await (await route.fetch()).json();
    const second = { id: "second-chat", name: "Second Chat", capabilities: { reasoning: true } };
    const unreviewed = { id: "new-chat", name: "New Model", capabilities: {}, unreviewed: true };
    await route.fulfill({ json: { ...models, data: [...models.data, second, unreviewed] } });
  });
}

const picker = (page: Page) => page.getByRole("dialog", { name: "Model", exact: true });
const chip = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const group = (page: Page, name: string) =>
  picker(page)
    .locator("div", { has: page.getByText(name, { exact: true }) })
    .last();
const putTo = (page: Page, id: string) =>
  page.waitForRequest((r) => r.method() === "PUT" && r.url().endsWith(`/conversations/${id}`));

test("A preset picked with the models sets up an open chat, which wears its name until changed @shared", async ({
  page,
  request,
}) => {
  await ownPresets(page);
  const chat = await createChat(request, "Preset");
  await openChat(page, chat);
  await chip(page, "Fixture Chat").click();
  // Presets come first, without those whose model isn't offered.
  await expect(picker(page).locator("button[data-option]").first()).toContainText("Brief Helper");
  await expect(group(page, "Presets").locator("button[data-option]")).toHaveText([
    /^Brief Helper\s*Second Chat$/,
  ]);
  const search = picker(page).getByRole("textbox", { name: "Search Models" });
  await search.fill("helper");
  await expect(picker(page).locator("button[data-option]")).toHaveCount(1);
  let put = putTo(page, chat.id);
  await picker(page)
    .getByRole("button", { name: /^Brief Helper/ })
    .click();
  const { name: _, ...setup } = presets[0]!;
  expect((await put).postDataJSON()).toEqual(setup);
  await expect(picker(page)).toBeHidden();

  // Another model changes the model alone, and the preset stays to pick again.
  await chip(page, "Brief Helper").click();
  await expect(
    picker(page).getByRole("button", { name: /^Brief Helper/, pressed: true }),
  ).toBeVisible();
  put = putTo(page, chat.id);
  await group(page, "Other").getByRole("button", { name: "Fixture Chat", exact: true }).click();
  expect((await put).postDataJSON()).toEqual({ model: "fixture-chat" });
  await chip(page, "Fixture Chat").click();
  await picker(page)
    .getByRole("button", { name: /^Brief Helper/ })
    .click();
  await expect(chip(page, "Brief Helper")).toBeVisible();

  // Edited instructions no longer match, so the chip names the model.
  await chip(page, "Chat Settings").click();
  await page.getByRole("button", { name: /^Standing Instructions…/ }).click();
  const dialog = page.getByRole("dialog", { name: "Standing Instructions", exact: true });
  await dialog.getByRole("textbox", { name: "Instructions" }).fill("Answer in two lines.");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(chip(page, "Second Chat")).toBeVisible();
});

test("A new chat starts with the preset picked for it @shared", async ({ page }) => {
  await ownPresets(page);
  // The fake Radiance has no second chat model, so the server is asked for its own.
  const asked: string[] = [];
  await page.route(/\/api\/plugins\/chat\/conversations(\/[^/]+\/messages)?$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON();
    asked.push(body.model);
    return route.continue({ postData: { ...body, model: "fixture-chat" } });
  });
  await newChat(page);
  await chip(page, "Fixture Chat").click();
  await picker(page)
    .getByRole("button", { name: /^Brief Helper/ })
    .click();
  await expect(chip(page, "Brief Helper")).toBeVisible();
  const put = page.waitForRequest(
    (r) => r.method() === "PUT" && /\/conversations\/[^/]+$/.test(r.url()),
  );
  await messageBox(page).fill("fixture:reply Hello.");
  await send(page).click();
  const { name: _, model: __, ...settings } = presets[0]!;
  expect((await put).postDataJSON()).toEqual(settings);
  await expect.poll(() => asked).toEqual(["second-chat", "second-chat"]);
});

test("Settings lists every preset with its model's name @shared", async ({ page }) => {
  await ownPresets(page);
  await open(page, "/settings/chat");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  for (const preset of presets)
    await expect(settings.getByText(preset.name, { exact: true })).toBeVisible();
  await expect(settings.getByText("Second Chat", { exact: true })).toBeVisible();
  await expect(settings.getByText("gone-chat")).toHaveCount(0);
});
