import { type Page } from "@playwright/test";

import { expandComposer, expect, generate, isPhone, test, unique, viewer } from "./fixtures";

/**
 * Opens Library › People searched for `name`, on phones from the search button. Already there, it
 * searches in place; elsewhere a closing dialog's own navigation can interrupt the visit, which
 * then runs again.
 */
async function findPerson(page: Page, name: string) {
  if (new URL(page.url()).pathname !== "/library")
    await expect(async () => {
      await page.goto("/library#people");
    }).toPass();
  const search = page.getByRole("textbox", { name: "Search People", exact: true });
  if (isPhone(page) && !(await search.isVisible()))
    await page.getByRole("button", { name: "Search People", exact: true }).click();
  await search.fill(name);
  return page.getByRole("list", { name: "People", exact: true }).getByRole("listitem", { name });
}

/** Saves a person through the API, as Library › People does. */
async function savePerson(page: Page, name: string, referenceIds: number[] = []) {
  const id = name.toLowerCase().replace(/\W+/g, "-");
  const saved = await page.request.put(`/api/plugins/library/items/people/${id}`, {
    data: { data: { referenceIds }, description: "Red hair, freckles", name, version: 0 },
  });
  expect(saved.ok()).toBe(true);
}

test("New Person saves a description and a gallery image, then is edited and deleted", async ({
  page,
  request,
}) => {
  const source = unique("A ranger portrait");
  const name = unique("Mara");
  const renamed = unique("Mara Vale");
  await generate(request, { prompt: source });
  // A phone's open search hides the toolbar's actions, so New Person comes first.
  await page.goto("/library#people");
  await page.getByRole("button", { name: "New Person", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New Person", exact: true });
  await editor.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await editor
    .getByRole("textbox", { name: "Visual Description", exact: true })
    .fill("Red hair, scar over left eye");
  await editor.getByRole("button", { name: "Choose Images", exact: true }).click();
  const choices = page.getByRole("dialog", { name: "Choose Images", exact: true });
  await choices.getByRole("textbox", { name: "Search Gallery", exact: true }).fill(source);
  await expect(choices.getByRole("listitem")).toHaveCount(1);
  await choices.getByRole("button", { name: `Add image: ${source}`, exact: true }).click();
  await choices.getByRole("button", { name: "Done", exact: true }).click();
  await expect(editor.getByRole("img", { name: "Cover", exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editor).toBeHidden();
  const card = await findPerson(page, name);
  await expect(card).toContainText("Red hair, scar over left eye");

  await card.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Person", exact: true });
  await edit.getByRole("textbox", { name: "Name", exact: true }).fill(renamed);
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  const person = await findPerson(page, renamed);
  await person.getByRole("button", { name: `Actions for ${renamed}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete Person", exact: true });
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(person).toBeHidden();
});

test("Save Person keeps a result as a person from the viewer's Edit", async ({ page, request }) => {
  const prompt = unique("A ranger at the gate");
  const name = unique("Ranger");
  const [media] = (await generate(request, { prompt })).results;
  await page.goto(`/images/${media}`);
  await viewer(page).getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Save Person…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save Person", exact: true });
  await expect(dialog).toContainText("Name them with @ in any prompt or chat.");
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(await findPerson(page, name)).toBeVisible();
});

test("Save Person keeps a selection of images as one person", async ({ page, request }) => {
  const front = unique("A ranger facing front");
  const side = unique("A ranger in profile");
  const name = unique("Selected ranger");
  await generate(request, { prompt: front });
  await generate(request, { prompt: side });
  await page.goto("/images");
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: `Select image: ${front}`, exact: true }).click();
  await page.getByRole("button", { name: `Select image: ${side}`, exact: true }).click();
  await page
    .getByRole("group", { name: "Selected Item Actions", exact: true })
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Save Person…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save Person", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  // Saving ends the selection.
  await expect(page.getByRole("group", { name: "Selected Item Actions" })).toBeHidden();

  const card = await findPerson(page, name);
  await card.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Person", exact: true });
  const second = edit.getByRole("img", { name: "Image 2", exact: true });
  const picture = await second.getAttribute("src");
  await edit.getByRole("button", { name: "Move Image 2 Earlier", exact: true }).click();
  await expect(edit.getByRole("img", { name: "Cover", exact: true })).toHaveAttribute(
    "src",
    picture!,
  );
});

test("People list the last saved first @shared", async ({ page }) => {
  const word = unique("Quill");
  await savePerson(page, `${word} Elder`);
  await savePerson(page, `${word} Younger`);
  const people = page.getByRole("list", { name: "People", exact: true }).getByRole("listitem");
  await findPerson(page, word);
  await expect(people).toHaveCount(2);
  await expect(people.first()).toHaveAccessibleName(`${word} Younger`);
});

test.describe(() => {
  // Once Studio's service worker takes the page, WebKit sends its requests past `page.route`.
  test.use({ serviceWorkers: "block" });

  // The fake Radiance has no vision model to read a face.
  test("Save Person fills the Visual Description from the image @shared", async ({
    page,
    request,
  }) => {
    const prompt = unique("A ranger by the fire");
    const [media] = (await generate(request, { prompt })).results;
    await page.route("**/api/plugins/library/people/describe", (route) =>
      route.fulfill({ json: { description: "Short red hair, freckles" } }),
    );
    await page.goto(`/images/${media}`);
    await viewer(page).getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("menuitem", { name: "Save Person…", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Save Person", exact: true });
    await expect(
      dialog.getByRole("textbox", { name: "Visual Description", exact: true }),
    ).toHaveValue("Short red hair, freckles");
  });
});

test("@ lists saved people in the prompt and inserts the one picked", async ({ page }) => {
  const name = unique("Momo");
  await savePerson(page, name);
  await page.goto("/images");
  const composer = await expandComposer(page);
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).click();
  // A phone edits in the full-screen editor.
  const prompt = (
    isPhone(page) ? page.getByRole("dialog", { name: "Prompt", exact: true }) : composer
  ).getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.pressSequentially(`@${name.slice(0, 8)}`);
  const people = page.getByRole("listbox", { name: "People", exact: true });
  await expect(people.getByRole("option")).toHaveCount(1);
  await expect(people.getByRole("option")).toContainText("Red hair, freckles");
  await prompt.press("Enter");
  await expect(people).toBeHidden();
  await expect(prompt).toHaveValue(`@${name} `);
});
