import { expect, test, unique } from "./fixtures";
import { pick } from "./helpers";
import { createChat, log, openChat, say } from "./helpers-chat";

test("A generation's card shows what it ran with, and Edit & Run queues a changed copy @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Calls");
  await openChat(page, { id, title });
  const prompt = unique("A heron at dawn");
  await say(page, `fixture:tool generate ${JSON.stringify({ prompt, models: ["fixture-image"] })}`);
  const tiles = log(page).locator('[role="button"][data-id]:not([inert] *)');
  await expect(tiles).toHaveCount(1);
  await expect(log(page).getByText("Generated 1 Image", { exact: true })).toBeVisible();
  // The card shows the prompt it ran, besides the message that asked for it.
  await expect(
    log(page)
      .locator("p")
      .filter({ hasText: new RegExp(`^${prompt}$`) }),
  ).toHaveCount(1);

  await log(page).getByRole("button", { name: "Call Actions", exact: true }).click();
  await pick(page, "Edit & Run…");
  const editor = page.getByRole("dialog", { name: "Edit & Run", exact: true });
  const changed = unique("A heron at dusk");
  await editor.getByRole("textbox", { name: "Prompt", exact: true }).fill(changed);
  await editor.getByRole("button", { name: "Run", exact: true }).click();
  await expect(editor).toBeHidden();

  // The new call joins the thread as the person's own, with its own result.
  await expect(log(page).getByText(/^Run by You/)).toBeVisible();
  await expect(
    log(page)
      .locator("p")
      .filter({ hasText: new RegExp(`^${changed}$`) }),
  ).toHaveCount(1);
  await expect(tiles).toHaveCount(2);
  await expect(log(page).getByText("Generated 1 Image", { exact: true })).toHaveCount(2);
});
