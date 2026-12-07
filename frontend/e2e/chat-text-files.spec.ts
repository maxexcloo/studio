import { expect, test } from "./fixtures";

test("A text file attached to a chat message goes into it as a fenced block", async ({ page }) => {
  await page.goto("/chat/new");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Summarise this.");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach Files", exact: true }).click();
  await (
    await chooser
  ).setFiles({ name: "shots.md", mimeType: "text/markdown", buffer: Buffer.from("# Shots\n") });
  await expect(message).toHaveValue("Summarise this.\n\nshots.md:\n```md\n# Shots\n```");

  const binary = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach Files", exact: true }).click();
  await (
    await binary
  ).setFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from([0, 1, 2]) });
  await expect(page.getByText("notes.txt isn't a text file or an image.")).toBeVisible();

  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page.getByText("A deterministic Studio fixture reply.", { exact: true }),
  ).toBeVisible();
});
