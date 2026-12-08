import { expect, test, unique } from "./fixtures";

test("Typing @ in a chat message offers saved people and Enter picks one, not Send @shared", async ({
  page,
}) => {
  const name = unique("Wren");
  const saved = await page.request.put(
    `/api/plugins/library/items/people/${name.toLowerCase().replace(/\W+/g, "-")}`,
    { data: { data: { referenceIds: [] }, description: "Short grey hair", name, version: 0 } },
  );
  expect(saved.ok()).toBe(true);
  await page.goto("/chat/new");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.pressSequentially(`Draw @${name.slice(0, 7)}`);
  const people = page.getByRole("listbox", { name: "People", exact: true });
  await expect(people.getByRole("option")).toHaveCount(1);
  await expect(people.getByRole("option")).toContainText("Short grey hair");
  await message.press("Enter");
  await expect(people).toBeHidden();
  await expect(message).toHaveValue(`Draw @${name} `);
  await expect(page).toHaveURL(/\/chat\/new$/);
});
