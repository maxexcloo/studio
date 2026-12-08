import { expect, test } from "./fixtures";

test("New Chat starts on Studio's text model, not the first listed @shared", async ({ page }) => {
  // Radiance can list a chat-capable model ahead of the text model, which the fake Radiance doesn't.
  await page.route("**/api/plugins/chat/models", async (route) => {
    const { data } = await (await route.fetch()).json();
    const upsampler = { id: "aaa-upsampler", name: "Aaa Upsampler", capabilities: { chat: true } };
    await route.fulfill({ json: { data: [upsampler, ...data] } });
  });
  await page.route("**/api/settings/work", async (route) => {
    const work = await (await route.fetch()).json();
    await route.fulfill({ json: { ...work, textModel: "fixture-chat" } });
  });
  await page.goto("/chat/new");
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toContainText(
    "Fixture Chat",
  );
});
