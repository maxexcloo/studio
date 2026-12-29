import { expect, open, test } from "./fixtures";

test("One switch prefers uncensored models, only with access @shared", async ({ page }) => {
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
  // The server says what stands in for a default, which depends on what the account saved.
  await page.route("**/api/models", async (route) => {
    const models = await (await route.fetch()).json();
    const image = saved.preferUncensored
      ? { model: "fixture-cold", reason: "uncensored" }
      : { model: "fixture-image", reason: "account" };
    await route.fulfill({ json: { ...models, defaults: { ...models.defaults, image } } });
  });
  const model = async () => {
    await open(page, "/create");
    await page.getByRole("textbox", { name: "Prompt", exact: true }).fill("a gum tree");
    const sent = page.waitForRequest((r) => r.url().endsWith("/api/jobs") && r.method() === "POST");
    await page.getByRole("button", { name: "Generate Image", exact: true }).click();
    return (await sent).postDataJSON().model;
  };
  await page.route("**/api/jobs", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  const prefers = page.getByRole("switch", { name: "Prefer Uncensored", exact: true });

  saved = { enhance: "off", imageModel: "fixture-image" };
  expect(await model()).toBe("fixture-image");
  await open(page, "/settings/models");
  await expect(prefers).not.toBeChecked();
  await page.getByText("Prefer Uncensored", { exact: true }).click();
  await expect.poll(() => saved.preferUncensored).toBe(true);
  expect(saved.imageModel).toBe("fixture-image");
  expect(await model()).toBe("fixture-cold");

  uncensoredModels = false;
  await open(page, "/settings/models");
  await expect(page.getByText("Text Model", { exact: true })).toHaveCount(1);
  await expect(prefers).toHaveCount(0);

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
