import { expect, test } from "./fixtures";
import { createChat, newChat, openChat } from "./helpers-chat";

test("Chat lists each model once by its readable name @shared", async ({ page }) => {
  // The fake Radiance lists a chat/ alias beside its chat model, as Radiance does.
  await newChat(page);
  const chip = page.getByRole("button", { name: "Fixture Chat", exact: true });
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await expect(async () => {
    await chip.click({ timeout: 2_000 });
    await expect(picker).toBeVisible({ timeout: 1_000 });
  }).toPass();
  const local = picker.locator("div", { has: page.getByText("Other", { exact: true }) });
  await expect(local.last().locator("button[data-option]")).toHaveText(["Fixture Chat"]);
  const recent = picker.locator("div", { has: page.getByText("Recent", { exact: true }) });
  await expect(recent.last().locator("button[data-option]")).toHaveText(["Fixture Chat"]);
});

test("Chat's model picker groups many models by family, then Cloud, searches them and puts recent ones first @shared", async ({
  page,
}) => {
  // The fake Radiance serves no cloud models, so the gateway's long list is added here.
  const clouds = Array.from({ length: 300 }, (_, i) => ({
    id: `cloud-${i}`,
    name: `Cloud Model ${i}`,
    cloud: true,
    capabilities: {},
  }));
  await page.route("**/api/assistant/models", async (route) => {
    const models = await (await route.fetch()).json();
    await route.fulfill({ json: { ...models, data: [...models.data, ...clouds] } });
  });
  await newChat(page);
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await page.getByRole("button", { name: "Fixture Chat", exact: true }).click();
  // Fixture Chat is current, so it appears in Recent as well as under its family.
  for (const group of ["Recent", "Other", "Cloud"])
    await expect(picker.getByText(group, { exact: true })).toBeVisible();
  await picker.getByRole("textbox", { name: "Search Models" }).fill("model 299");
  await expect(picker.locator("button[data-option]")).toHaveCount(1);
  await picker.getByRole("button", { name: "Cloud Model 299", exact: true }).click();
  await expect(picker).toBeHidden();
  await page.getByRole("button", { name: "Cloud Model 299", exact: true }).click();
  const recent = picker.locator("div", { has: page.getByText("Recent", { exact: true }) });
  await expect(recent.last().locator("button[data-option]")).toHaveText(["Cloud Model 299"]);
  await expect(picker.getByText("Other", { exact: true })).toBeVisible();
});

test("New Chat starts on Studio's text model, not the first listed @shared", async ({ page }) => {
  // Radiance can list a chat-capable model ahead of Studio's text default, which the fake Radiance doesn't.
  await page.route("**/api/assistant/models", async (route) => {
    const models = await (await route.fetch()).json();
    const upsampler = { id: "aaa-upsampler", name: "Aaa Upsampler", capabilities: { chat: true } };
    await route.fulfill({ json: { ...models, data: [upsampler, ...models.data] } });
  });
  await newChat(page);
  await expect(page.getByRole("button", { name: "Fixture Chat", exact: true })).toBeVisible();
});

test("A reasoning model's picker sets how hard the chat thinks @shared", async ({
  page,
  request,
}) => {
  // The fake Radiance's chat model doesn't reason, so its card says so here.
  await page.route("**/api/assistant/models", async (route) => {
    const models = await (await route.fetch()).json();
    for (const m of models.data) m.thinking = ["off", "low", "medium", "high"];
    await route.fulfill({ json: models });
  });
  const chat = await createChat(request, "Thinking");
  await openChat(page, chat);
  await page.getByRole("button", { name: "Fixture Chat", exact: true }).click();
  const thinking = page.getByRole("radiogroup", { name: "Thinking", exact: true });
  const saved = page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().endsWith(`/conversations/${chat.id}`),
  );
  await thinking.getByRole("radio", { name: "High", exact: true }).click({ force: true });
  expect((await saved).postDataJSON().thinking).toBe("high");
  await expect(thinking.getByRole("radio", { name: "High", exact: true })).toBeChecked();
});

test("A model with more than four levels lists them, and shows the nearest it has to the one chosen", async ({
  page,
  request,
}) => {
  await page.route("**/api/assistant/models", async (route) => {
    const models = await (await route.fetch()).json();
    for (const m of models.data) m.thinking = ["off", "low", "medium", "xhigh", "max"];
    await route.fulfill({ json: models });
  });
  const chat = await createChat(request, "Thinking Levels");
  await request.put(`/api/plugins/chat/conversations/${chat.id}`, { data: { thinking: "high" } });
  await openChat(page, chat);
  await page.getByRole("button", { name: "Fixture Chat", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  const thinking = picker.getByRole("button", { name: /Thinking/ });
  await expect(thinking).toContainText("Medium");
  const saved = page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().endsWith(`/conversations/${chat.id}`),
  );
  await thinking.click();
  await page.getByRole("option", { name: "Extra High", exact: true }).click();
  expect((await saved).postDataJSON().thinking).toBe("xhigh");
  await expect(thinking).toContainText("Extra High");
});

test("A long model name is cut short, so the message box's controls keep one row", async ({
  page,
}) => {
  const name = "A Chat Model With Quite an Unreasonably Long Name Uncensored";
  await page.route("**/api/assistant/models", async (route) => {
    const models = await (await route.fetch()).json();
    for (const m of models.data) m.name = name;
    await route.fulfill({ json: models });
  });
  await newChat(page);
  const chip = (await page.getByRole("button", { name, exact: true }).boundingBox())!;
  const send = (await page.getByRole("button", { name: "Send", exact: true }).boundingBox())!;
  expect(Math.abs(chip.y + chip.height / 2 - send.y - send.height / 2)).toBeLessThan(2);
  expect(send.x + send.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});
