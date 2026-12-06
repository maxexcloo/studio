import { expect, test } from "./fixtures";

test("Chat lists each model once by its readable name @shared", async ({ page }) => {
  // Radiance can list a chat alias beside its model, which the fake Radiance doesn't.
  await page.route("**/api/plugins/chat/models", async (route) => {
    const { data } = await (await route.fetch()).json();
    const alias = { ...data[0], id: `chat/${data[0].id}`, parent: data[0].id };
    await route.fulfill({ json: { data: [...data, alias] } });
  });
  await page.goto("/chat");
  const chip = page.getByRole("combobox", { name: "Model", exact: true });
  await expect(chip).toContainText("Fixture Chat");
  await chip.click();
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.getByRole("option", { name: "Fixture Chat" })).toBeVisible();
});
