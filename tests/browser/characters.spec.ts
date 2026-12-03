import { expect, test } from "@playwright/test";

import {
  closeTextEditor,
  create,
  expandComposer,
  fixtures,
  image,
  pickerTab,
  pressGenerate,
  profiles,
  serveProfiles,
  signIn,
  stamp,
  viewerAction,
} from "./fixtures";

const mara = {
  id: "chr-mara",
  name: "Mara",
  description: "red-haired ranger, scar over left eye",
  referenceIds: ["asset-front", "asset-side"],
  references: ["asset-front", "asset-side"].map((id) => ({
    id,
    name: "Character Image",
    thumbnailUrl: image,
    url: image,
    width: 1024,
    height: 1024,
  })),
  createdAt: stamp,
  updatedAt: stamp,
  missing: 0,
};

test("New Person saves a visual description and primary reference from the gallery", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push({
    id: "portrait",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "Portrait of a ranger",
    width: 1024,
    height: 1024,
    createdAt: stamp,
  });
  state.gallery.push({ ...state.gallery[0], id: "profile", prompt: "Ranger in profile" });
  await page.goto("/library#characters");
  await expect(page.getByText("No people.", { exact: true })).toBeVisible();
  const newPerson = page.getByRole("button", { name: "New Person", exact: true });
  await newPerson.click();
  const editor = page.getByRole("dialog", { name: "New Person", exact: true });
  await editor.getByRole("textbox", { name: "Name", exact: true }).fill("Mara");
  const description = editor.getByRole("textbox", { name: "Visual Description", exact: true });
  await description.click();
  // Phones edit the description full screen; desktops type in place.
  const phone = await page.evaluate(() => "phone" in document.documentElement.dataset);
  await (
    phone
      ? page
          .getByRole("dialog", { name: "Visual Description", exact: true })
          .getByRole("textbox", { name: "Visual Description", exact: true })
      : description
  ).fill("red-haired ranger");
  await closeTextEditor(page, "Visual Description");
  await expect(description).toHaveValue("red-haired ranger");
  const addReference = editor.getByRole("button", { name: "Add Reference", exact: true });
  await addReference.press("Enter");
  const picker = page.getByRole("dialog", { name: "Choose References", exact: true });
  // The picker owns focus until Escape returns it to the editor.
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(editor).toBeVisible();
  await expect(addReference).toBeFocused();
  await addReference.click();
  await pickerTab(page, "Images", "Gallery");
  await picker.getByRole("button", { name: "Add image: Ranger", exact: true }).click();
  await picker.getByRole("button", { name: "Add image: Ranger in Profile", exact: true }).click();
  await picker.getByRole("button", { name: "Done", exact: true }).click();
  await expect(picker).toBeHidden();
  await editor.getByRole("button", { name: "Alternate Reference 1", exact: true }).click();
  await editor.getByRole("menuitem", { name: "Make Primary", exact: true }).click();
  await editor.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editor).toBeHidden();
  expect(state.characters[0]).toMatchObject({
    name: "Mara",
    description: "red-haired ranger",
    referenceIds: ["asset-profile", "asset-portrait"],
  });
  await expect(
    page.getByRole("list", { name: "People", exact: true }).getByRole("listitem", { name: "Mara" }),
  ).toBeVisible();
});

test("A person is edited and deleted from their menu", async ({ page }) => {
  const state = await fixtures(page);
  state.characters.push(mara);
  await page.goto("/library#characters");
  const actions = page.getByRole("button", { name: "Actions for Mara", exact: true });
  await actions.click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit Person", exact: true });
  await editor.getByRole("textbox", { name: "Name", exact: true }).fill("Mara Vale");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeHidden();
  expect(state.characters[0]).toMatchObject({ name: "Mara Vale", referenceIds: mara.referenceIds });
  await page.getByRole("button", { name: "Actions for Mara Vale", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete Person", exact: true });
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No people.", { exact: true })).toBeVisible();
  expect(state.characters).toHaveLength(0);
});

test("A member sees People and Presets in the Library, and a group without People only Presets", async ({
  page,
}) => {
  await fixtures(page);
  await signIn(page, { id: "member", role: "user", features: {} });
  await page.goto("/library#characters");
  await expect(page.getByText("No people.", { exact: true })).toBeVisible();
  // The administration sections stay hidden.
  const select = page.getByRole("combobox", { name: "Library Section", exact: true });
  const nav = page.getByRole("navigation", { name: "Library Sections", exact: true });
  await expect(select.or(nav)).toBeVisible();
  if (await nav.isVisible()) await expect(nav.getByRole("link")).toHaveText(["Presets", "People"]);
  else await expect(select).toHaveText("People");
  await signIn(page, { id: "member", role: "user", features: { characters: false } });
  await page.goto("/images");
  await page.goto("/library#characters");
  await expect(page.getByText("No presets.", { exact: true })).toBeVisible();
});

test("Save Person keeps a result as a person with the assistant's name and looks", async ({
  page,
}) => {
  const state = await fixtures(page);
  await page.route("**/api/assistant", (route) =>
    route.fulfill({
      json: { available: true, vision: true, presets: [], themes: [], changes: [] },
    }),
  );
  state.gallery.push({
    id: "ranger",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "Portrait of a ranger",
    width: 1024,
    height: 1024,
    createdAt: stamp,
  });
  await page.goto("/images");
  await page.getByRole("button", { name: /^Open image:/ }).click();
  await viewerAction(page, "Discover", "Save Person");
  const dialog = page.getByRole("dialog", { name: "Save Person", exact: true });
  await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Mara");
  await expect(
    dialog.getByRole("textbox", { name: "Visual Description", exact: true }),
  ).toHaveValue("red-haired ranger, scar over left eye");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(state.characters[0]).toMatchObject({
    name: "Mara",
    description: "red-haired ranger, scar over left eye",
    referenceIds: ["ranger"],
  });
});

test("@ names a saved person in the prompt, and the run moves to a model that keeps their face", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.characters.push(mara);
  await serveProfiles(page, [
    ...profiles,
    {
      ...profiles[0],
      id: "image:keeper",
      label: "Face Keeper",
      recipe: undefined,
      familyName: undefined,
      editReferences: true,
      keepsCharacters: true,
      mediaInputs: [{ id: "reference" }],
    },
  ]);
  await create(page);
  // Composing opens the full composer on desktop; phones expand the Generate sheet.
  if (await page.locator("[data-composer-prompt]").count()) await expandComposer(page);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.focus();
  await page.keyboard.insertText("@ma");
  const people = page.getByRole("listbox", { name: "People", exact: true });
  await people.getByRole("option", { name: /Mara/ }).click();
  await expect(people).toBeHidden();
  await expect(prompt).toHaveValue("@Mara ");
  await prompt.pressSequentially("at the market");
  const model = page.getByRole("combobox", { name: "Model", exact: true });
  await expect(model).toContainText("Face Keeper");
  await expect(model).toContainText("keeps Mara's face");
  await pressGenerate(page);
  await expect.poll(() => state.jobs.length).toBe(1);
  expect(state.jobs[0].input).toMatchObject({
    profileId: "image:keeper",
    prompt: "@Mara at the market",
  });
});
