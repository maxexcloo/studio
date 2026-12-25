import { expect, isPhone, open, test, unique } from "./fixtures";

test("Dream's idea lists take new, edited and removed entries and go back to their defaults", async ({
  page,
}, { project }) => {
  // Each project has a list of its own, as they share the account.
  const [title, noun] = {
    phone: ["Twists", "Twist"],
    "phone-webkit": ["Palettes", "Palette"],
  }[project.name] ?? ["Moods", "Mood"];
  await page.request.delete(`/api/plugins/dream/idea-lists/${noun.toLowerCase()}`);
  await open(page, "/dream-settings/taste");
  // Ideas sits beside Taste, which a phone picks from its title.
  if (isPhone(page)) {
    await page.getByRole("button", { name: "Taste", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Ideas", exact: true }).click();
  } else {
    await page.getByRole("link", { name: "Ideas", exact: true }).click();
  }
  const list = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: title, exact: true, level: 3 }) });
  const back = list.getByRole("button", { name: "Use Default", exact: true });
  await expect(list).toBeVisible();
  await expect(back).toBeHidden();
  const more = list.getByRole("button", { name: /^Show More/ });
  const rows = list.getByRole("button", { name: /^More for / });

  const text = unique("a lantern parade");
  await list.getByRole("button", { name: `New ${noun}`, exact: true }).click();
  const add = page.getByRole("dialog", { name: `New ${noun}`, exact: true });
  await add.getByRole("textbox", { name: noun, exact: true }).fill(text);
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await more.click();
  const all = (await rows.count()) - 1;
  await expect(list.getByText(text, { exact: true })).toBeVisible();
  await expect(back).toBeVisible();

  await list.getByRole("button", { name: `More for ${text}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: `Edit ${noun}`, exact: true });
  await edit.getByRole("textbox", { name: noun, exact: true }).fill(`${text} at dusk`);
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(list.getByText(`${text} at dusk`, { exact: true })).toBeVisible();

  // Taking it out again leaves the list as it came.
  await list.getByRole("button", { name: `More for ${text} at dusk`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
  await expect(list.getByText(`${text} at dusk`, { exact: true })).toBeHidden();
  await expect(back).toBeHidden();

  const emptied = await page.request.put(`/api/plugins/dream/idea-lists/${noun.toLowerCase()}`, {
    data: { entries: [] },
  });
  expect(emptied.ok()).toBe(true);
  await expect(list.getByText(`No ${title}`, { exact: true })).toBeVisible();
  await back.click();
  await expect(rows).toHaveCount(all);
  await expect(back).toBeHidden();
});
