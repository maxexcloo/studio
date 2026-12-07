import { expect, test, unique } from "./fixtures";

test("A chat whose model is gone answers on an available one", async ({ page, request }) => {
  const created = await request.post("/api/plugins/chat/conversations", {
    data: { title: unique("Imported"), model: "fixture-chat" },
  });
  const { id } = (await created.json()) as { id: string };
  // An imported chat can name a model Radiance no longer lists, which the fake Radiance can't.
  await page.route(`**/api/plugins/chat/conversations/${id}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const thread = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...thread, conversation: { ...thread.conversation, model: "gone-chat" } },
    });
  });
  await page.goto(`/chat/${id}`);
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toContainText(
    "Fixture Chat",
  );
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("fixture:reply Still here.");
  const sent = page.waitForRequest(`**/api/plugins/chat/conversations/${id}/messages`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({ model: "fixture-chat" });
  await expect(page.getByText("Still here.", { exact: true })).toBeVisible();
});
