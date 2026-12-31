import type { Page } from "@playwright/test";

import { expect, open, test } from "./fixtures";
import { createChat, log, messageBox, newChat, openChat, send } from "./helpers-chat";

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

const everyones = [
  { name: "brief helper", model: "fixture-chat", instructions: "Answer at length." },
  { name: "Shared Helper", model: "second-chat", instructions: "Answer kindly.", variety: "high" },
];

/**
 * Gives a page presets of its own, so the account's stay as they are for the other specs, and two
 * more chat models, one unreviewed. Held back, the event stream can't bring what other specs save.
 */
async function ownPresets(page: Page, shared: Record<string, unknown>[] = []) {
  let saved: Record<string, unknown> = { chatPresets: presets };
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/preferences", (route) => {
    if (route.request().method() === "PATCH")
      saved = { ...saved, ...route.request().postDataJSON() };
    return route.fulfill({ json: saved });
  });
  await page.route(/\/api\/plugins\/chat\/presets/, (route) => {
    const request = route.request();
    const name = new URL(request.url()).searchParams.get("name");
    if (request.method() !== "GET") shared = shared.filter((p) => p.name !== name);
    if (request.method() === "PUT") shared = [...shared, request.postDataJSON()];
    return route.fulfill({ json: shared });
  });
  // Offering to everyone is for several people, which single-user mode hides.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), singleUser: false } });
  });
  // Studio itself has none of these models, so it would refuse to give a chat one.
  await page.route(/\/api\/plugins\/chat\/conversations\/[^/]+$/, (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ json: route.request().postDataJSON() })
      : route.fallback(),
  );
  await page.route("**/api/assistant/models", async (route) => {
    const models = await (await route.fetch()).json();
    const second = {
      id: "second-chat",
      name: "Second Chat",
      thinking: ["off", "low", "medium", "high"],
      capabilities: {},
    };
    const unreviewed = { id: "new-chat", name: "New Model", capabilities: {}, unreviewed: true };
    const data = [...models.data, second, unreviewed];
    // The server lists each preset as its model's entry, an account's own over everyone's.
    const own = (saved.chatPresets ?? []) as { name: string; model: string }[];
    const taken = new Set(own.map((p) => p.name.toLowerCase()));
    const listed = [
      ...own.map((p) => ({ ...p, everyone: false })),
      ...(shared as typeof own)
        .filter((p) => !taken.has(p.name.toLowerCase()))
        .map((p) => ({ ...p, everyone: true })),
    ].flatMap(({ name, model, everyone }) => {
      const card = data.find((m) => m.id === model);
      const id = `preset:${everyone ? "everyone" : "own"}:${name}`;
      return card ? [{ ...card, id, name, preset: { model, name: card.name, everyone } }] : [];
    });
    await route.fulfill({ json: { ...models, data: [...data, ...listed] } });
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
  // A preset lists among its model's family, without those whose model isn't offered.
  await expect(picker(page).getByText("Presets", { exact: true })).toHaveCount(0);
  await expect(
    group(page, "Other").locator("button[data-option]").filter({ hasText: "Second Chat" }),
  ).toHaveText([/^Brief Helper\s*Second Chat$/, /^Second Chat$/]);
  const search = picker(page).getByRole("textbox", { name: "Search Models" });
  await search.fill("helper");
  await expect(picker(page).locator("button[data-option]")).toHaveCount(1);
  let put = putTo(page, chat.id);
  await picker(page)
    .getByRole("button", { name: /^Brief Helper/ })
    .click();
  const { name: _, ...setup } = presets[0]!;
  // A preset that says nothing of Enhance puts the chat's back to its default.
  expect((await put).postDataJSON()).toEqual({ ...setup, enhance: "", enhanceDefault: true });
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
  const asked: Record<string, unknown>[] = [];
  await page.route(/\/api\/plugins\/chat\/conversations$/, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON();
    asked.push(body);
    return route.continue({ postData: { ...body, model: "fixture-chat" } });
  });
  await newChat(page);
  await chip(page, "Fixture Chat").click();
  await picker(page)
    .getByRole("button", { name: /^Brief Helper/ })
    .click();
  await expect(chip(page, "Brief Helper")).toBeVisible();
  await messageBox(page).fill("fixture:reply Hello.");
  await send(page).click();
  await expect(log(page).getByText("fixture:reply Hello.", { exact: true })).toBeVisible();
  // One request makes the chat with its settings and first message.
  const { name: _, ...settings } = presets[0]!;
  await expect
    .poll(() => asked)
    .toMatchObject([{ ...settings, message: { content: "fixture:reply Hello." } }]);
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

test("A preset offered to everyone sets up a chat, and one's own keeps its name @shared", async ({
  page,
  request,
}) => {
  await ownPresets(page, everyones);
  const chat = await createChat(request, "Preset");
  await openChat(page, chat);
  await chip(page, "Fixture Chat").click();
  await expect(
    group(page, "Other").locator("button[data-option]").filter({ hasText: "Second Chat" }),
  ).toHaveText([
    /^Brief Helper\s*Second Chat$/,
    /^Second Chat$/,
    /^Shared Helper\s*Second Chat\s*Everyone$/,
  ]);
  const put = putTo(page, chat.id);
  await picker(page)
    .getByRole("button", { name: /^Shared Helper/ })
    .click();
  expect((await put).postDataJSON()).toEqual({
    model: "second-chat",
    thinking: "",
    instructions: "Answer kindly.",
    variety: "high",
    enhance: "",
    enhanceDefault: true,
    servers: [],
  });
  await expect(chip(page, "Shared Helper")).toBeVisible();
});

test("A chat saves as a preset for everyone, marked uncensored only with access @shared", async ({
  page,
  request,
}) => {
  await ownPresets(page);
  let uncensoredModels = true;
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    const me = await response.json();
    me.access.features.uncensoredModels = uncensoredModels;
    await route.fulfill({ response, json: me });
  });
  const chat = await createChat(request, "Preset");
  const dialog = page.getByRole("dialog", { name: "Save as Preset", exact: true });
  const start = async () => {
    await openChat(page, chat);
    await chip(page, "Chat Settings").click();
    await page.getByRole("button", { name: "Save as Preset…", exact: true }).click();
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Open Helper");
  };
  await start();
  await dialog.getByText("Offer to Everyone", { exact: true }).click();
  await dialog.getByText("Uncensored", { exact: true }).click();
  const put = page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().endsWith("/api/plugins/chat/presets"),
  );
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  expect((await put).postDataJSON()).toMatchObject({
    name: "Open Helper",
    model: "fixture-chat",
    uncensored: true,
  });
  await expect(dialog).toBeHidden();

  uncensoredModels = false;
  await start();
  await expect(dialog.getByRole("switch", { name: "Offer to Everyone" })).toBeVisible();
  await expect(dialog.getByRole("switch", { name: "Uncensored" })).toHaveCount(0);
});

test("Everyone's presets are changed in Administration and only listed in Settings @shared", async ({
  page,
}) => {
  await ownPresets(page, [everyones[1]!]);
  await open(page, "/settings/chat");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: /^Show More/ }).click();
  await expect(settings.getByText("Shared Helper", { exact: true })).toBeVisible();
  await expect(settings.getByText("Everyone", { exact: true })).toHaveCount(1);
  const more = (name: string) =>
    page.getByRole("button", { name: `More for ${name}`, exact: true });
  await expect(more("Brief Helper")).toBeVisible();
  await expect(more("Shared Helper")).toHaveCount(0);

  await open(page, "/administration/chat");
  await more("Shared Helper").click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Preset", exact: true });
  await expect(edit.getByRole("textbox", { name: "Instructions" })).toHaveValue("Answer kindly.");
  await edit.getByRole("textbox", { name: "Name", exact: true }).fill("Kind Helper");
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(more("Shared Helper")).toHaveCount(0);
  await more("Kind Helper").click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(more("Kind Helper")).toHaveCount(0);
});
