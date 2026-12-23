import { expect, test } from "./fixtures";
import { answered, createChat, log, openChat, say, withActions } from "./helpers-chat";

test("An edited message keeps its earlier version, which the thread steps back to", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Versions");
  await openChat(page, { id, title });
  await say(page, "fixture:reply First answer.");
  const messages = log(page);
  await answered(page, "First answer.");
  await (
    await withActions(page, "fixture:reply First answer.")
  )
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Edit Message", exact: true })
    .fill("fixture:reply Second answer.");
  await page.getByRole("button", { name: "Send", exact: true }).first().click();
  await expect(log(page).getByText("Second answer.", { exact: true })).toBeVisible();
  await expect(log(page).getByText("First answer.", { exact: true })).toHaveCount(0);

  await withActions(page, "fixture:reply Second answer.");
  const versions = messages.getByRole("group", { name: "Versions", exact: true });
  await expect(versions.getByText("2 of 2", { exact: true })).toBeVisible();
  await versions.getByRole("button", { name: "Previous Version", exact: true }).click();
  await expect(log(page).getByText("First answer.", { exact: true })).toBeVisible();
  await expect(log(page).getByText("Second answer.", { exact: true })).toHaveCount(0);
  await withActions(page, "fixture:reply First answer.");
  await expect(versions.getByText("1 of 2", { exact: true })).toBeVisible();
});

test("A reply written again shows its versions without a reload", async ({ page, request }) => {
  const { id, title } = await createChat(request, "Regenerated");
  await openChat(page, { id, title });
  await say(page, "fixture:reply Only answer.");
  await (
    await withActions(page, "Only answer.")
  )
    .getByRole("button", { name: "Regenerate", exact: true })
    .click();
  await withActions(page, "Only answer.");
  await expect(
    log(page).getByRole("group", { name: "Versions", exact: true }).getByText("2 of 2"),
  ).toBeVisible();
});
