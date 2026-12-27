import { expect, open, test } from "./fixtures";

test("Uncensored Writing has Studio's own writing use the uncensored model, only with access @shared", async ({
  page,
}) => {
  let uncensoredModels = true;
  let saved: Record<string, unknown> = {};
  // Held back, the event stream can't bring what other specs save.
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    const me = await response.json();
    me.access.features.uncensoredModels = uncensoredModels;
    await route.fulfill({ response, json: me });
  });
  await page.route("**/api/preferences", (route) => {
    if (route.request().method() === "PATCH")
      saved = { ...saved, ...route.request().postDataJSON() };
    return route.fulfill({ json: saved });
  });
  await page.route("**/api/plugins/chat/models", async (route) => {
    const models = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...models, uncensored: uncensoredModels ? "cloud/open-writer" : "" },
    });
  });
  await page.route("**/api/plugins/chat/assistant", (route) =>
    route.fulfill({ json: { text: "a tall gum tree" } }),
  );
  const writer = async () => {
    await open(page, "/create");
    await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("a gum tree");
    const sent = page.waitForRequest(
      (r) => r.url().endsWith("/api/plugins/chat/assistant") && r.method() === "POST",
    );
    await page.getByRole("button", { name: "Generate Image", exact: true }).click();
    return (await sent).postDataJSON().model;
  };
  const row = page.getByRole("switch", { name: "Uncensored Writing", exact: true });

  saved = { enhance: "improve:enhance" };
  expect(await writer()).toBe("fixture-chat");
  await open(page, "/settings/account");
  await expect(row).not.toBeChecked();
  await page.getByText("Uncensored Writing", { exact: true }).click();
  await expect(row).toBeChecked();
  await expect.poll(() => saved.uncensoredWriting).toBe(true);
  expect(await writer()).toBe("cloud/open-writer");

  uncensoredModels = false;
  await open(page, "/settings/account");
  await expect(page.getByRole("switch", { name: "Uncensored", exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(await writer()).toBe("fixture-chat");
});
