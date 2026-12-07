import { expect, solidPng, test } from "./fixtures";

test("Images attached to a chat message reach a model that reads them", async ({ page }) => {
  await page.goto("/chat/new");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach Images", exact: true }).click();
  await (
    await chooser
  ).setFiles([
    { name: "red.png", mimeType: "image/png", buffer: solidPng(48, 32, [200, 40, 40]) },
    { name: "blue.png", mimeType: "image/png", buffer: solidPng(32, 48, [40, 40, 200]) },
  ]);
  const attached = page.getByRole("group", { name: "Attached Images", exact: true });
  await expect(attached.getByRole("button", { name: /^Open Image/ })).toHaveCount(2);
  await attached.getByRole("button", { name: "Remove Image 2", exact: true }).click();
  await expect(attached.getByRole("button", { name: /^Open Image/ })).toHaveCount(1);

  await page.getByRole("textbox", { name: "Message", exact: true }).fill("What is this?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/^I see 1 image\./)).toBeVisible();
  const sent = page.getByRole("group", { name: "Your Images", exact: true });
  await sent.getByRole("button", { name: "Open Image 1", exact: true }).click();
  await expect(page.getByRole("button", { name: "Close Preview", exact: true })).toBeVisible();
});
