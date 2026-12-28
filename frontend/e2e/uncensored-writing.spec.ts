import { expect, open, test } from "./fixtures";

test("Uncensored Writing has Studio's own writing use the uncensored model, only with access @shared", async ({
  page,
}) => {
  let uncensoredModels = true;
  let off: string[] | undefined;
  let saved: Record<string, unknown> = {};
  // Held back, the event stream can't bring what other specs save.
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    const me = await response.json();
    me.access.features.uncensoredModels = uncensoredModels;
    me.access.off = off;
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
  await expect(page.getByText("Recent Prompts", { exact: true })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Uncensored", exact: true })).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect(await writer()).toBe("fixture-chat");

  // Turned off by the person rather than their group, it can be turned on again.
  off = ["uncensoredModels"];
  const asked: unknown[] = [];
  await page.route("**/api/me/features", async (route) => {
    const body = route.request().postDataJSON();
    asked.push(body);
    uncensoredModels = body.uncensoredModels;
    off = uncensoredModels ? undefined : ["uncensoredModels"];
    const response = await page.request.get("/api/me");
    await route.fulfill({ response });
  });
  await open(page, "/settings/account");
  const uncensored = page.getByRole("switch", { name: "Uncensored", exact: true });
  await expect(uncensored).not.toBeChecked();
  await page.getByText("Uncensored", { exact: true }).click();
  await expect(uncensored).toBeChecked();
  await expect.poll(() => asked).toEqual([{ uncensoredModels: true }]);
  await page.getByText("Uncensored", { exact: true }).click();
  await expect(uncensored).not.toBeChecked();
  await expect.poll(() => asked).toEqual([{ uncensoredModels: true }, { uncensoredModels: false }]);
});
