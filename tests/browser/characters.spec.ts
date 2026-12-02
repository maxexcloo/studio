import { type Page, expect, test } from "@playwright/test";

import { outfitPart, scenePart, withCharacter } from "../../shared/characters";
import {
  closeReferences,
  closeTextEditor,
  create,
  editorMenu,
  expandAssistantMenu,
  fixtures,
  image,
  openReferenceChoices,
  pickerTab,
  profiles,
  promptMenu,
  section,
  serveProfiles,
  signIn,
  stamp,
  viewerChangeMenu,
} from "./fixtures";

const mara = {
  id: "chr-mara",
  name: "Mara",
  description: "red-haired ranger, green cloak, scar over left eye",
  referenceIds: ["asset-front", "asset-side"],
  references: ["asset-front", "asset-side"].map((id) => ({
    id,
    name: "Character Image",
    thumbnailUrl: image,
    url: image,
    width: 1024,
    height: 1024,
  })),
  missing: 0,
};

async function openCharacters(page: Page) {
  const references = await openReferenceChoices(page);
  await references.getByText("Characters", { exact: true }).click();
  return references;
}

test("Library card ratings hide with Undo and feed the References sort", async ({ page }) => {
  const state = await fixtures(page);
  state.characters.push(
    { ...mara, createdAt: "2026-01-01T00:00:00Z" },
    { ...mara, id: "chr-ada", name: "Ada", createdAt: "2026-01-02T00:00:00Z" },
  );
  await page.goto("/library#characters");
  const list = page.getByRole("list", { name: "Characters", exact: true });
  const names = () =>
    list
      .getByRole("listitem")
      .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
  const actions = page.getByRole("button", { name: "Actions for Mara", exact: true });
  const rate = async (label: string) => {
    await actions.click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  };
  await expect.poll(names).toEqual(["Ada", "Mara"]);
  const sort = page.getByRole("button", { name: "Sort Cards", exact: true });
  await sort.click();
  await page.getByRole("menuitemradio", { name: "Liked First", exact: true }).click();
  await rate("Like");
  await expect.poll(names).toEqual(["Mara", "Ada"]);
  await rate("Dislike");
  await expect.poll(names).toEqual(["Ada"]);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(names).toEqual(["Mara", "Ada"]);
  await rate("Dislike");
  await expect.poll(names).toEqual(["Ada"]);
  await sort.click();
  await page.getByRole("menuitemradio", { name: "Disliked First", exact: true }).click();
  await expect.poll(names).toEqual(["Mara", "Ada"]);
  await rate("Dislike");
  await expect.poll(names).toEqual(["Ada", "Mara"]);

  // The picker and Library remember their own order.
  await page.goto("/images");
  await create(page);
  const references = await openCharacters(page);
  const options = references.getByRole("button", { name: /^Use character: / });
  await expect(options.first()).toHaveAccessibleName("Use character: Ada");
  const pickerSort = references.getByRole("button", { name: "Sort References", exact: true });
  await pickerSort.click();
  await expect(
    page.getByRole("menuitemradio", { name: "Liked First", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Name Z–A", exact: true }).click();
  await expect(options.first()).toHaveAccessibleName("Use character: Mara");
  await closeReferences(page);
  await openCharacters(page);
  await expect(options.first()).toHaveAccessibleName("Use character: Mara");
});

test("Library bulk actions undo a dislike and keep the card that failed deletion selected", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.characters.push(mara, { ...mara, id: "chr-ada", name: "Ada" });
  const failedDelete = "**/api/characters/chr-ada";
  await page.route(failedDelete, (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ status: 409, json: { error: "Ada is in use." } })
      : route.fallback(),
  );
  await page.goto("/library#characters");
  const list = page.getByRole("list", { name: "Characters", exact: true });
  const selection = page.getByRole("group", { name: "Card Selection", exact: true });
  const select = async () => {
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Select Items", exact: true })
      .click();
    await selection.getByRole("checkbox", { name: "Select All", exact: true }).check();
  };
  await select();
  await selection.getByRole("button", { name: "Dislike", exact: true }).click();
  await expect(list).toBeHidden();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(list.getByRole("listitem")).toHaveCount(2);

  await select();
  await selection.getByRole("button", { name: "Delete", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Delete Characters", exact: true });
  await expect(confirmation.getByText(/images stay in the gallery/i)).toBeVisible();
  await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("checkbox", { name: "Select Ada", exact: true })).toBeChecked();
  await expect(selection.getByText("1 selected", { exact: true })).toBeVisible();
});

test("Selecting cards takes a click or Space anywhere on the card instead of opening it", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.characters.push(mara);
  await page.goto("/library#characters");
  const card = page
    .getByRole("list", { name: "Characters", exact: true })
    .getByRole("listitem", { name: "Mara", exact: true });
  const check = card.getByRole("checkbox", { name: "Select Mara", exact: true });
  await page.getByRole("dialog").getByRole("button", { name: "Select Items", exact: true }).click();
  await card.getByRole("img", { name: "Mara", exact: true }).click();
  await expect(check).toBeChecked();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await card.getByText(mara.description, { exact: true }).click();
  await expect(check).not.toBeChecked();
  await card.press(" ");
  await expect(check).toBeChecked();
});

test("Picking a character places its first image and leads the prompt with it, and picking it again takes both out", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.characters.push(mara);
  await create(page);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("A misty forest path at dawn");
  const references = await openCharacters(page);
  await expect(references.getByText("2 images", { exact: true })).toBeVisible();
  // The test profile starts from its reference (img2img) and no model edits with them, which the
  // tab says.
  await expect(
    references.getByText(
      "Image Quality keeps a reference's pose and layout. For new scenes, choose a model that edits with references.",
    ),
  ).toBeVisible();
  await references.getByRole("button", { name: "Use character: Mara", exact: true }).click();
  await expect(
    references.getByRole("button", { name: "Remove character: Mara", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await closeReferences(page);
  await expect(prompt).toHaveValue(withCharacter("A misty forest path at dawn", mara.description));
  await expect(page.getByRole("img", { name: "Reference 1", exact: true })).toBeVisible();
  await openCharacters(page);
  await page.getByRole("button", { name: "Remove character: Mara", exact: true }).click();
  await closeReferences(page);
  await expect(prompt).toHaveValue("A misty forest path at dawn");
  await expect(page.getByRole("img", { name: "Reference 1", exact: true })).toHaveCount(0);
});

for (const count of [1, 2])
  test(`Applying and removing a character preserves ${count} pre-existing manual references`, async ({
    page,
  }) => {
    const state = await fixtures(page);
    state.characters.push(mara);
    const profile = {
      ...profiles[0],
      editReferences: true,
      keepsCharacters: true,
      mediaInputs: [{ id: "image", max: 2 }],
    };
    await serveProfiles(page, [profile]);
    const references = (count === 1 ? [mara.references[1]] : mara.references).map((asset) => ({
      ...asset,
      slot: "image",
    }));
    await page.addInitScript(
      ({ references, profileId }) => {
        localStorage.setItem(
          "studio-composer-draft:local",
          JSON.stringify({
            image: {
              input: {
                kind: "image",
                profileId,
                prompt: "A forest path.",
                referenceAssets: references.map((asset) => ({
                  assetId: asset.id,
                  slot: asset.slot,
                })),
              },
              references,
              sessionId: "",
              operation: "image",
            },
          }),
        );
      },
      { references, profileId: profile.id },
    );
    await create(page);
    await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
      "A forest path.",
    );
    await openCharacters(page);
    await page.getByRole("button", { name: "Use character: Mara", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Remove character: Mara", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Remove character: Mara", exact: true }).click();
    await closeReferences(page);
    await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
      "A forest path.",
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          JSON.parse(localStorage.getItem("studio-composer-draft:local")!).image.references.map(
            (asset: { id: string }) => asset.id,
          ),
        ),
      )
      .toEqual(references.map((asset) => asset.id));
  });

test("A model switch and replacement are shown before placing the chosen character reference", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.characters.push(mara);
  const keeper = {
    ...profiles[0],
    id: "image:keeper",
    label: "Keeper Fast",
    displayName: "Keeper Fast",
    editReferences: true,
    keepsCharacters: true,
  };
  await serveProfiles(page, [...profiles, keeper]);
  await page.addInitScript(
    ({ reference, profileId }) => {
      localStorage.setItem(
        "studio-composer-draft:local",
        JSON.stringify({
          image: {
            input: {
              kind: "image",
              profileId,
              prompt: "A forest path.",
              referenceAssets: [{ assetId: reference.id, slot: "image" }],
            },
            references: [{ ...reference, slot: "image" }],
            sessionId: "",
            operation: "image",
          },
        }),
      );
    },
    {
      reference: { ...mara.references[0], id: "asset-manual", name: "Manual portrait" },
      profileId: profiles[0].id,
    },
  );

  await create(page);
  const references = await openCharacters(page);
  const use = references.getByRole("button", { name: "Use character: Mara", exact: true });
  await use.click();
  const confirm = page.getByRole("dialog", { name: "Use Mara", exact: true });
  await expect(confirm.getByText("Switch to Keeper Fast.", { exact: true })).toBeVisible();
  await expect(confirm.getByText("Replace Manual portrait.", { exact: true })).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(use).toHaveAttribute("aria-pressed", "false");
  await references.getByRole("button", { name: "Actions for Mara", exact: true }).click();
  await page.getByRole("menuitem", { name: "Choose Reference…", exact: true }).click();
  await confirm.getByRole("radio", { name: "Alternate Reference 1", exact: true }).check();
  await confirm.getByRole("button", { name: "Use", exact: true }).click();
  await expect(references.getByText("Alternate Reference 1", { exact: true })).toBeVisible();
  await closeReferences(page);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    withCharacter("A forest path.", mara.description),
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const { profileId, referenceAssets } = JSON.parse(
          localStorage.getItem("studio-composer-draft:local")!,
        ).image.input;
        return { profileId, referenceAssets };
      }),
    )
    .toEqual({
      profileId: "image:keeper",
      referenceAssets: [{ slot: "image", assetId: "asset-side" }],
    });
});

test("Use in Composer stages Library cards in the composer, moving to a model that keeps characters", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.characters.push(mara);
  const harbour = "a foggy harbour at dawn";
  state.scenes.push({ id: "scene-1", name: "Harbour", description: harbour, references: [] });
  const keeper = {
    ...profiles[0],
    id: "image:keeper",
    label: "Keeper Fast",
    displayName: "Keeper Fast",
    editReferences: true,
    keepsCharacters: true,
  };
  await serveProfiles(page, [...profiles, keeper]);
  await page.goto("/library#characters");
  await page.getByRole("button", { name: "Use Mara in Composer", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Use Mara", exact: true });
  await expect(confirm.getByText("Switch to Keeper Fast.", { exact: true })).toBeVisible();
  await expect(
    confirm.getByRole("radio", { name: "Primary Reference", exact: true }),
  ).toBeChecked();
  await confirm.getByRole("button", { name: "Use", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(prompt).toHaveValue(withCharacter("", mara.description));
  await expect(page.getByRole("img", { name: "Reference 1", exact: true })).toBeVisible();

  await page.goto("/library#scenes");
  await page.getByRole("button", { name: "Use Harbour in Composer", exact: true }).click();
  await expect(prompt).toHaveValue(withCharacter(scenePart(harbour, true), mara.description));

  const ideas = page.waitForRequest(
    (request) =>
      request.url().endsWith("/api/suggestions") &&
      request.postDataJSON()?.cardIds?.includes("scene-1"),
  );
  const menu = await promptMenu(page, "Prompt");
  await ideas;
  await expect(menu.getByRole("menuitem", { name: "Suggestions", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Review Prompt", exact: true })).toBeVisible();
  await expandAssistantMenu(menu, "Templates");
  await expect(menu.getByRole("menuitem", { name: "Improve Prompt", exact: true })).toBeEnabled();
  await expect(prompt).toHaveValue(withCharacter(scenePart(harbour, true), mara.description));
  expect(state.jobs).toHaveLength(0);
});

test("New Character saves a visual description and primary reference from the References sheet", async ({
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
  await create(page);
  const references = await openCharacters(page);
  const newCharacter = references.getByRole("button", { name: "New Character", exact: true });
  await newCharacter.press("Enter");
  const editor = page.getByRole("dialog", { name: "New Character", exact: true });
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
  const picker = page.getByRole("dialog", { name: "Choose Character References", exact: true });
  // The card picker owns focus until Escape returns it to the editor.
  await expect(picker).toBeVisible();
  if (phone) {
    await expect(page.getByRole("dialog", { name: "Add References", exact: true })).toHaveCount(0);
    await expect
      .poll(() => picker.evaluate((dialog) => dialog.contains(document.activeElement)))
      .toBe(true);
    await expect(
      picker.getByRole("textbox", { name: "Search Gallery", exact: true }),
    ).not.toBeFocused();
  }
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(editor).toBeVisible();
  await expect(addReference).toBeFocused();
  await expect(editor.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Mara");
  await addReference.click();
  // Upload is the Uploads tab's first tile, as in References, rather than a toolbar button.
  await expect(picker.getByRole("button", { name: "Upload Image", exact: true })).toHaveCount(0);
  await pickerTab(page, "Images", "Uploads");
  await expect(
    picker.getByRole("listitem").first().getByRole("button", { name: "Upload Image" }),
  ).toBeEnabled();
  await pickerTab(page, "Images", "Gallery");
  // Preview opens above the popup, and Escape closes only the preview.
  await picker
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: "Add image: Portrait of a ranger" }) })
    .getByRole("button", { name: "Preview", exact: true })
    .click();
  const preview = page.getByRole("dialog", { name: "Preview", exact: true });
  await expect(preview.getByRole("img", { name: "Portrait of a ranger" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(picker).toBeVisible();
  await picker
    .getByRole("button", { name: "Add image: Portrait of a ranger", exact: true })
    .click();
  await picker.getByRole("button", { name: "Add image: Ranger in profile", exact: true }).click();
  await picker.getByRole("button", { name: "Done", exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(
    editor.getByRole("button", { name: "Primary Reference", exact: true }),
  ).toBeVisible();
  await editor.getByRole("button", { name: "Alternate Reference 1", exact: true }).click();
  await editor.getByRole("menuitem", { name: "Make Primary", exact: true }).click();
  await editor.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(newCharacter).toBeFocused();
  expect(state.characters[0]).toMatchObject({
    name: "Mara",
    description: "red-haired ranger",
    referenceIds: ["asset-profile", "asset-portrait"],
  });
  await expect(
    references.getByRole("button", { name: "Use character: Mara", exact: true }),
  ).toBeVisible();
});

test("A character written from a name and description is improved in place, then Generate References compares its candidates and the winner becomes its image", async ({
  page,
}) => {
  const state = await fixtures(page);
  const improved: unknown[] = [];
  await page.route("**/api/assistant/cards/improve", (route) => {
    improved.push(route.request().postDataJSON());
    return route.fulfill({
      json: { ok: true, description: "red-haired woman in her thirties, freckles, slim build" },
    });
  });
  await page.goto("/library#characters");
  await page.getByRole("button", { name: "New Character", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New Character", exact: true });
  await editor.getByRole("textbox", { name: "Name", exact: true }).fill("Mara");
  const description = editor.getByRole("textbox", { name: "Visual Description", exact: true });
  await description.click();
  // Phones edit the description full screen, its tools beside the text; desktops type in place.
  const phone = await page.evaluate(() => "phone" in document.documentElement.dataset);
  const box = phone
    ? page.getByRole("dialog", { name: "Visual Description", exact: true })
    : editor;
  const text = box.getByRole("textbox", { name: "Visual Description", exact: true });
  await text.fill("red hair, freckles");
  // Improve alone runs on click, replacing the text in place; Undo leads the AI menu after.
  await box.getByRole("button", { name: "Improve", exact: true }).click();
  await expect(text).toHaveValue("red-haired woman in her thirties, freckles, slim build");
  expect(improved).toEqual([
    { kind: "characters", name: "Mara", description: "red hair, freckles" },
  ]);
  const menu = await promptMenu(box, "Visual Description");
  await menu.getByRole("menuitem", { name: "Undo", exact: true }).click();
  await expect(text).toHaveValue("red hair, freckles");
  await box.getByRole("button", { name: "Improve", exact: true }).click();
  await expect(text).toHaveValue("red-haired woman in her thirties, freckles, slim build");
  await closeTextEditor(page, "Visual Description");
  // A character needs an image to save on its own; Generate References saves it waiting on them.
  await expect(editor.getByRole("button", { name: "Create", exact: true })).toBeDisabled();
  await editor.getByRole("button", { name: "Generate References", exact: true }).click();
  await expect(page).toHaveURL(/\/compare\/compare-1$/);
  expect(
    state.characters.map(({ name, description, referenceIds, candidates }) => [
      name,
      description,
      referenceIds,
      candidates,
    ]),
  ).toEqual([["Mara", "red-haired woman in her thirties, freckles, slim build", [], "compare-1"]]);
  expect(state.comparisons[0].requests[0].input.prompt).toContain("red-haired woman");
  await expect(
    page.getByText("The winner joins Mara's images in Library.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Pick Seed 2 as Winner", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Clear Winner Seed 2", exact: true }),
  ).toBeVisible();
  expect(state.characters[0].referenceIds).toEqual([state.comparisons[0].winnerItemId]);
});

async function saveToLibrary(page: Page, kind: "Character" | "Outfit" | "Scene") {
  await page.getByRole("menuitem", { name: "Save to Library…", exact: true }).click();
  await page.getByRole("menuitem", { name: kind, exact: true }).click();
}

test("Save to Library opens a Character from a Gallery image, named and described by the assistant", async ({
  page,
  isMobile,
}) => {
  const state = await fixtures(page);
  state.gallery.push({
    id: "ranger",
    jobId: "ranger-job",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "A ranger in a green cloak",
    width: 1024,
    height: 1024,
    createdAt: stamp,
  });
  await page.route("**/api/assistant", (route) =>
    route.fulfill({
      json: {
        available: true,
        vision: true,
        presets: [],
        themes: [],
        changes: Array.from({ length: 28 }, (_, index) => ({
          id: `edit-${index}`,
          label: `Edit Template ${index + 1}`,
          actions: ["edit"],
        })),
      },
    }),
  );
  const asked: { field: string; assetIds: string[] }[] = [];
  await page.route("**/api/assistant/cards/ideas", (route) => {
    const body = route.request().postDataJSON();
    asked.push(body);
    const options =
      body.field === "name"
        ? ["Wren", "Mara", "Ivy", "Ash", "Rook", "Sloane"]
        : [
            "red-haired ranger, green cloak",
            "freckled redhead, slim build",
            "young ranger",
            "green-eyed ranger",
            "scarred ranger",
            "tall ranger",
          ];
    return route.fulfill({ json: { ok: true, options } });
  });
  await page.goto("/images");
  await page
    .getByRole("button", { name: "Open image: Ranger in a Green Cloak", exact: true })
    .click({ button: "right" });
  const edit = page.getByRole("menuitem", { name: "Edit", exact: true });
  if (isMobile) await edit.click();
  else await edit.press("ArrowRight");
  const save = page.getByRole("menuitem", { name: "Save to Library…", exact: true });
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport();
  await saveToLibrary(page, "Character");
  await expect(page).toHaveURL(/\/library#characters$/);
  const editor = page.getByRole("dialog", { name: "New Character", exact: true });
  await expect(
    editor.getByRole("button", { name: "Primary Reference", exact: true }),
  ).toBeVisible();
  // Name and Description each offer ideas written from the images; a pick has Undo.
  const name = editor.getByRole("textbox", { name: "Name", exact: true });
  const suggestName = () =>
    editor.getByRole("button", { name: "Suggest Name", exact: true }).click();
  await suggestName();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Ash",
    "Ivy",
    "Mara",
    "Rook",
    "Sloane",
    "Wren",
    "Custom…",
    "Refresh",
  ]);
  await page.getByRole("menuitem", { name: "Wren", exact: true }).click();
  await expect(name).toHaveValue("Wren");
  await suggestName();
  await page.getByRole("menuitem", { name: "Undo", exact: true }).click();
  await expect(name).toHaveValue("");
  await suggestName();
  await page.getByRole("menuitem", { name: "Mara", exact: true }).click();
  await expect(name).toHaveValue("Mara");
  if (
    (await editor
      .getByRole("textbox", { name: "Visual Description", exact: true })
      .getAttribute("inputmode")) === "none"
  )
    await editorMenu(editor, "Visual Description", "Custom…");
  else await promptMenu(editor, "Visual Description");
  const described = [
    "freckled redhead, slim build",
    "green-eyed ranger",
    "red-haired ranger, green cloak",
    "scarred ranger",
    "tall ranger",
    "young ranger",
  ];
  for (const [index, idea] of described.entries())
    await expect(page.getByRole("menu").getByRole("menuitem").nth(index)).toHaveText(idea);
  await page.getByRole("menuitem", { name: "red-haired ranger, green cloak", exact: true }).click();
  await closeTextEditor(page, "Visual Description");
  await expect(
    editor.getByRole("textbox", { name: "Visual Description", exact: true }),
  ).toHaveValue("red-haired ranger, green cloak");
  // Each field asks once; its ideas stay for the images.
  expect(asked).toEqual([
    { kind: "characters", field: "name", assetIds: ["asset-ranger"] },
    { kind: "characters", field: "description", assetIds: ["asset-ranger"] },
  ]);
  await editor.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editor).toBeHidden();
  const cards = page.getByRole("list", { name: "Characters", exact: true });
  await expect(cards.getByRole("listitem", { name: "Mara", exact: true })).toContainText(
    "red-haired ranger, green cloak",
  );
  // Delete asks first and leaves the gallery image.
  await page.getByRole("button", { name: "Actions for Mara", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete Character", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByText("No characters.", { exact: true })).toBeVisible();
  expect(state.characters).toEqual([]);
});

for (const source of ["Chat", "Dream"] as const)
  test(`Save to Library prefills a character named by ${source}`, async ({ page }) => {
    const state = await fixtures(page);
    const context = {
      character: { name: "Ivo", description: "tall smith, shaved head" },
    };
    state.gallery.push({
      id: "ivo",
      jobId: "ivo-job",
      type: "image",
      status: "done",
      url: image,
      thumbnailUrl: image,
      prompt: "A tall smith at the forge",
      width: 1024,
      height: 1024,
      createdAt: stamp,
      ...(source === "Chat"
        ? { resultSet: { id: "set-ivo", title: "Forge Tales", index: 0, context } }
        : { dream: { state: "kept", cardContext: context } }),
    });
    const attempts: { galleryItemId: string }[] = [];
    let releaseRetry!: () => void;
    const holdingRetry = new Promise<void>((resolve) => (releaseRetry = resolve));
    if (source === "Chat")
      await page.route("**/api/reference-assets/from-gallery", async (route) => {
        attempts.push(route.request().postDataJSON());
        if (attempts.length === 1)
          return route.fulfill({ status: 503, json: { error: "Temporary link failure" } });
        await holdingRetry;
        return route.fallback();
      });
    await page.goto("/images");
    await page
      .getByRole("button", { name: "Open image: Tall Smith at the Forge", exact: true })
      .click();
    await viewerChangeMenu(page);
    const resultUrl = page.url();
    await saveToLibrary(page, "Character");
    await expect(page).toHaveURL(/\/library#characters$/);
    const editor = page.getByRole("dialog", { name: "New Character", exact: true });
    if (source === "Chat") {
      const error = page.getByRole("alert").filter({ hasText: "Temporary link failure" });
      await error.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(error).toBeHidden();
      const loaded = page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/reference-assets/from-gallery") && response.ok(),
      );
      try {
        await section(page, "Library", "Outfits");
      } finally {
        releaseRetry();
      }
      await (await loaded).finished();
      await page.getByRole("button", { name: "New Outfit", exact: true }).click();
      const outfit = page.getByRole("dialog", { name: "New Outfit", exact: true });
      await expect(outfit).toBeVisible();
      await expect(editor).toBeHidden();
      await outfit.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(outfit).toBeHidden();
      await section(page, "Library", "Characters");
    }
    await expect(editor.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Ivo");
    await expect(
      editor.getByRole("textbox", { name: "Visual Description", exact: true }),
    ).toHaveValue("tall smith, shaved head");
    await editor.getByRole("button", { name: "Create", exact: true }).click();
    await expect(editor).toBeHidden();
    expect(state.characters[0]).toMatchObject({
      name: "Ivo",
      description: "tall smith, shaved head",
      referenceIds: ["asset-ivo"],
    });
    if (source === "Chat") {
      await page.goBack();
      await expect(page).toHaveURL(resultUrl);
      await page.goForward();
      await expect(page.getByRole("listitem", { name: "Ivo", exact: true })).toBeVisible();
      await expect(editor).toBeHidden();
      expect(attempts).toEqual([{ galleryItemId: "ivo" }, { galleryItemId: "ivo" }]);
    }
  });

test("A member sees only their cards and Presets in the Library, and a group without Characters only Presets", async ({
  page,
}) => {
  await fixtures(page);
  await signIn(page, { id: "member", role: "user", features: {} });
  await page.goto("/library#characters");
  await expect(page.getByText("No characters.", { exact: true })).toBeVisible();
  // The administration sections stay hidden.
  const select = page.getByRole("combobox", { name: "Library Section", exact: true });
  const nav = page.getByRole("navigation", { name: "Library Sections", exact: true });
  await expect(select.or(nav)).toBeVisible();
  if (await nav.isVisible())
    await expect(nav.getByRole("link")).toHaveText([
      "Inbox",
      "Characters",
      "Outfits",
      "Scenes",
      "Presets",
    ]);
  else await expect(select).toHaveText("Characters");
  await signIn(page, { id: "member", role: "user", features: { characters: false } });
  await page.goto("/images?compose=1");
  await expect(
    (await openReferenceChoices(page)).getByText("Characters", {
      exact: true,
    }),
  ).toHaveCount(0);
  await page.goto("/library#characters");
  await expect(page.getByText("No presets.", { exact: true })).toBeVisible();
});

test("A character can be edited while its portrait is being made", async ({ page }) => {
  const state = await fixtures(page);
  const portrait = { jobId: "portrait-job", status: "making" };
  state.characters.push({
    ...mara,
    referenceIds: [],
    references: [],
    portrait,
  });
  await page.goto("/library#characters");
  await page.getByRole("button", { name: "Actions for Mara", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit Character", exact: true });
  const name = editor.getByRole("textbox", { name: "Name", exact: true });
  await name.click();
  await name.fill("Mara Vale");
  const saved = page.waitForRequest(
    (request) => request.method() === "PUT" && request.url().endsWith("/api/characters/chr-mara"),
  );
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  expect((await saved).postDataJSON()).toEqual({
    name: "Mara Vale",
    description: mara.description,
  });
  await expect(editor).toBeHidden();
  await expect(page.getByRole("listitem", { name: "Mara Vale", exact: true })).toContainText(
    "Making Portrait",
  );
  expect(state.characters[0]).toMatchObject({ name: "Mara Vale", referenceIds: [], portrait });
});

test("Make Sheet follows the card's sheet until its views show on the card", async ({ page }) => {
  const state = await fixtures(page);
  state.characters.push(structuredClone(mara));
  await page.goto("/library#characters");
  const card = page
    .getByRole("list", { name: "Characters", exact: true })
    .getByRole("listitem", { name: "Mara", exact: true });
  await page.getByRole("button", { name: "Actions for Mara", exact: true }).click();
  await page.getByRole("menuitem", { name: "Make Sheet", exact: true }).click();
  await expect(card).toContainText("2 images · Making Sheet");
  expect(state.characters[0].sheet.jobId).toBe("sheet-job");
  // A sheet in the making can't be made again.
  await page.getByRole("button", { name: "Actions for Mara", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Make Sheet", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  state.characters[0].sheet = {
    ...state.characters[0].sheet,
    status: "done",
    panels: ["face", "front", "side", "back", "sheet"].map((role) => ({
      ...mara.references[0],
      id: `asset-${role}`,
      role,
    })),
  };
  await page.reload();
  await expect(card).toContainText("2 images · Sheet");
  const views = card.getByRole("group", { name: "Mara's Sheet", exact: true });
  for (const role of ["Face", "Front", "Side", "Back"])
    await expect(views.getByRole("img", { name: `Mara ${role}`, exact: true })).toBeVisible();
  // A view opens full size over the page, and Escape closes only it.
  await views.getByRole("button", { name: "Preview Mara Front", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "Preview", exact: true });
  await expect(preview.getByRole("img", { name: "Mara Front", exact: true })).toBeVisible();
  await expect(preview.getByRole("status", { name: "Current Result", exact: true })).toHaveText(
    "2 / 4",
  );
  await page.keyboard.press("ArrowRight");
  await expect(preview.getByRole("img", { name: "Mara Side", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  // Only the Library stays.
  await expect(page.getByRole("dialog")).toHaveCount(1);
  // The editor shows the sheet too, and makes it again.
  await page.getByRole("button", { name: "Actions for Mara", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit Character", exact: true });
  const sheet = editor.getByRole("region", { name: "Sheet", exact: true });
  await expect(
    sheet.getByRole("group", { name: "Mara's Sheet", exact: true }).getByRole("img"),
  ).toHaveCount(4);
  await sheet.getByRole("button", { name: "Make Sheet Again", exact: true }).click();
  await expect(sheet.getByRole("status")).toHaveText("Making Sheet…");
});

test("A legacy card can label and replace approved views individually", async ({ page }) => {
  const state = await fixtures(page);
  state.characters.push(structuredClone(mara));
  const edit = async () => {
    await page.getByRole("button", { name: "Actions for Mara", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    return page.getByRole("dialog", { name: "Edit Character", exact: true });
  };
  await page.goto("/library#characters");
  const editor = await edit();
  const views = editor.getByRole("region", { name: "Approved Views" });
  const portrait = views.getByRole("combobox", { name: "Neutral Portrait", exact: true });
  const angle = views.getByRole("combobox", { name: "Three-Quarter View", exact: true });
  await portrait.click();
  await views
    .getByRole("listbox", { name: "Neutral Portrait", exact: true })
    .getByRole("option", { name: "Primary Reference", exact: true })
    .click();
  await angle.click();
  await views
    .getByRole("listbox", { name: "Three-Quarter View", exact: true })
    .getByRole("option", { name: "Alternate Reference 1", exact: true })
    .click();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toBeHidden();
  expect(state.characters[0]).toMatchObject({
    referenceIds: mara.referenceIds,
    views: { portrait: "asset-front", threeQuarter: "asset-side" },
  });

  await edit();
  await expect(portrait).toHaveValue("Primary Reference");
  await views.getByRole("button", { name: "Generate Neutral Portrait", exact: true }).click();
  await expect(page).toHaveURL(/\/compare\/compare-1$/);
  await expect(
    page.getByText("Picking a winner approves it as Mara's Neutral Portrait in Library."),
  ).toBeVisible();
  expect(state.characters[0].views.portrait).toBe("asset-front");
  await page.getByRole("button", { name: "Pick Seed 2 as Winner", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Clear Winner Seed 2", exact: true }),
  ).toBeVisible();
  const winner = state.comparisons[0].winnerItemId;
  expect(state.characters[0]).toMatchObject({
    referenceIds: [winner, "asset-side"],
    views: { portrait: winner, threeQuarter: "asset-side" },
  });

  await page.goto("/images");
  await create(page);
  const references = await openCharacters(page);
  await expect(references.getByText("Reference: Neutral Portrait", { exact: true })).toBeVisible();
  await references.getByRole("button", { name: "Use character: Mara", exact: true }).click();
  await expect(
    references.getByRole("button", { name: "Remove character: Mara", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("Picking and removing outfits preserves handwritten text even when it matches a saved card", async ({
  page,
}) => {
  const state = await fixtures(page);
  const yellow = "a yellow raincoat";
  state.outfits.push(
    { id: "out-yellow", name: "Yellow", description: yellow, references: [] },
    { id: "out-red", name: "Red", description: "a red raincoat", references: [] },
  );
  await create(page);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  const typed = `${outfitPart(yellow)} At a bus stop.`;
  await prompt.fill(typed);
  const pick = async (label: string) => {
    const references = await openReferenceChoices(page);
    await references.getByText("Outfits", { exact: true }).click();
    await references.getByRole("button", { name: label, exact: true }).click();
    await closeReferences(page);
  };
  await pick("Use outfit: Red");
  await expect(prompt).toHaveValue(`${outfitPart("a red raincoat")} ${typed}`);
  await pick("Remove outfit: Red");
  await expect(prompt).toHaveValue(typed);
  await pick("Use outfit: Yellow");
  await expect(prompt).toHaveValue(typed);
  await pick("Remove outfit: Yellow");
  await expect(prompt).toHaveValue(typed);
});

test("Outfits and scenes go into the prompt in order from the References sheet, and are made in the Library", async ({
  page,
}) => {
  const state = await fixtures(page);
  state.gallery.push({
    id: "gala-cover",
    type: "image",
    status: "done",
    url: image,
    thumbnailUrl: image,
    prompt: "An emerald dress",
    width: 1024,
    height: 1024,
    createdAt: stamp,
  });
  const raincoat = "a yellow raincoat and black rubber boots";
  const harbour = "a foggy harbour at dawn";
  state.outfits.push({ id: "outfit-1", name: "Raincoat", description: raincoat, references: [] });
  state.scenes.push({ id: "scene-1", name: "Harbour", description: harbour, references: [] });
  await create(page);
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await prompt.fill("Walking slowly.");
  const pick = async (tab: string, name: string) => {
    const references = await openReferenceChoices(page);
    await references.getByText(tab, { exact: true }).click();
    await references.getByRole("button", { name, exact: true }).click();
    await closeReferences(page);
  };
  // Picked scene first, the outfit still goes before it.
  await pick("Scenes", "Use scene: Harbour");
  await pick("Outfits", "Use outfit: Raincoat");
  await expect(prompt).toHaveValue(`${outfitPart(raincoat)} ${scenePart(harbour)} Walking slowly.`);
  await pick("Outfits", "Remove outfit: Raincoat");
  await expect(prompt).toHaveValue(`${scenePart(harbour)} Walking slowly.`);
  // Library › Outfits saves a new card.
  await page.goto("/library#outfits");
  await page.getByRole("button", { name: "New Outfit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New Outfit", exact: true });
  await editor.getByRole("textbox", { name: "Name", exact: true }).fill("Gala");
  await editor
    .getByRole("textbox", { name: "Prompt", exact: true })
    .last()
    .fill("an emerald gown and gold heels");
  await editor.getByRole("button", { name: "Add Cover", exact: true }).click();
  const cover = page.getByRole("dialog", { name: "Add Cover", exact: true });
  await cover.getByRole("button", { name: "Add image: An emerald dress", exact: true }).click();
  await cover.getByRole("button", { name: "Done", exact: true }).click();
  await expect(cover).toBeHidden();
  await editor.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editor).toBeHidden();
  expect(state.outfits.map((card) => [card.name, card.description])).toEqual([
    ["Raincoat", raincoat],
    ["Gala", "an emerald gown and gold heels"],
  ]);

  expect(state.outfits[1].referenceIds).toEqual(["asset-gala-cover"]);
  expect(state.comparisons).toEqual([]);

  const search = page.getByRole("textbox", { name: "Search Cards", exact: true });
  const searchButton = page.getByRole("button", { name: "Search Cards", exact: true });
  const openSearch = async () => {
    if (await searchButton.isVisible()) await searchButton.click();
  };
  await openSearch();
  await search.fill("Harbour");
  if (await page.getByRole("button", { name: "Close Search", exact: true }).isVisible())
    await page.getByRole("button", { name: "Close Search", exact: true }).click();
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
  await section(page, "Library", "Scenes");
  await expect(page).toHaveURL(/\/library#scenes$/);
  await openSearch();
  await expect(search).toHaveValue("Harbour");
  if (await page.getByRole("button", { name: "Close Search", exact: true }).isVisible())
    await page.getByRole("button", { name: "Close Search", exact: true }).click();
  const choose = async (name: string, action: string) => {
    await page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await choose("Harbour", "Edit");
  const scene = page.getByRole("dialog", { name: "Edit Scene", exact: true });
  await scene.getByRole("textbox", { name: "Name", exact: true }).first().fill("Morning Harbour");
  await scene
    .getByRole("textbox", { name: "Layout", exact: true })
    .last()
    .fill("Boats on the left");
  await scene.getByRole("button", { name: "Add Angle", exact: true }).click();
  const angles = scene.getByRole("region", { name: "Camera Angles", exact: true });
  await angles.getByRole("textbox", { name: "Name", exact: true }).fill("Pier");
  // An angle needs its camera before the scene saves.
  await expect(scene.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await angles
    .getByRole("textbox", { name: "Camera", exact: true })
    .fill("From the end of the pier");
  await scene.getByRole("button", { name: "Save", exact: true }).click();
  await expect(scene).toBeHidden();
  expect(state.scenes[0]).toMatchObject({
    layout: "Boats on the left",
    angles: [{ name: "Pier", camera: "From the end of the pier" }],
  });
  await choose("Morning Harbour", "Like");
  await expect.poll(() => state.scenes[0]?.rating).toBe("liked");
  await choose("Morning Harbour", "Delete");
  const deletion = page.getByRole("dialog", { name: "Delete Scene", exact: true });
  await deletion.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(deletion).toBeHidden();
  await expect(page.getByText("No scenes.", { exact: true })).toBeVisible();
  expect(state.outfits).toHaveLength(2);
});
