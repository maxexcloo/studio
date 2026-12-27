// The character wizard: from one picture to a named, described character with its pictures.
import { expect, open, solidPng, test, unique, upload } from "./fixtures";
import { closeFilters, pick, pickFilter, viewerAction, viewerReady } from "./helpers";

test("New Character writes and pictures a person from one upload", async ({ page, request }) => {
  await open(page, "/settings/characters");
  await page.getByRole("button", { name: "New Character", exact: true }).click();
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await wizard.getByLabel("Upload Picture", { exact: true }).setInputFiles({
    name: "start.png",
    mimeType: "image/png",
    buffer: solidPng(384, 512, [180, 120, 90]),
  });
  await expect(
    wizard.getByRole("button", { name: "Picture", exact: true }).locator("img"),
  ).toBeVisible();
  await wizard.getByRole("button", { name: "Next", exact: true }).click();
  await expect(wizard.getByRole("textbox", { name: "Appearance", exact: true })).toHaveValue(
    /short silver hair/,
  );
  const name = unique("Mara");
  await wizard.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await wizard.getByRole("button", { name: "Next", exact: true }).click();

  // The picture it started from is the face; the rest are made from it in turn.
  const pictures = wizard.getByRole("group", { name: "Pictures", exact: true });
  await expect(pictures.locator("img")).toHaveCount(1);
  await wizard.getByRole("button", { name: "Make All", exact: true }).click();
  const create = wizard.getByRole("button", { name: "Create", exact: true });
  await expect(wizard.getByRole("button", { name: "Make All", exact: true })).toBeHidden();
  // Three rounds of jobs, one after another.
  await expect(pictures.locator("img")).toHaveCount(6, { timeout: 20_000 });
  await expect(create).toBeEnabled();

  // One is dropped, and nothing is saved until Create.
  await pictures.getByRole("button", { name: "Expressions", exact: true }).click();
  await pick(page, "Remove");
  await expect(pictures.locator("img")).toHaveCount(5);
  const saved = async () =>
    ((await (await request.get("/api/characters")).json()) as Record<string, unknown>[]).find(
      (c) => c.name === name,
    );
  expect(await saved()).toBeUndefined();
  await create.click();
  await expect(wizard).toBeHidden();
  const character = (await saved())!;
  expect(character.appearance).toMatch(/short silver hair/);
  expect(
    [character.face, character.body, character.turnaround, character.angle].every(Boolean),
  ).toBe(true);
  expect(character.expressions).toBeUndefined();

  // It goes back into the same steps to fill its gaps.
  await page.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Character", exact: true });
  await edit.getByText("Pictures", { exact: true }).click();
  await edit.getByRole("button", { name: "Make", exact: true }).click();
  await expect(
    edit.getByRole("group", { name: "Pictures", exact: true }).locator("img"),
  ).toHaveCount(6);
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  expect((await saved())!.expressions).toBeTruthy();
});

test("A character starts from an item's menu and keeps its place when closed @shared", async ({
  page,
  request,
}) => {
  const id = await upload(request, `${unique("Start")}.png`, [90, 120, 180]);
  await open(page, `/images/${id}`);
  await viewerReady(page);
  await viewerAction(page, "More");
  await pick(page, "New Character…");
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await expect(wizard.locator(`img[src*="/${id}/"]`)).toBeVisible();
  await wizard.getByRole("textbox", { name: "Description", exact: true }).fill("a sailor");
  await wizard.getByRole("button", { name: "Close", exact: true }).click();
  await expect(wizard).toBeHidden();
  await viewerAction(page, "More");
  await pick(page, "New Character…");
  await expect(wizard.getByRole("textbox", { name: "Description", exact: true })).toHaveValue(
    "a sailor",
  );

  // A name already taken goes back to it, and creating one says so, leading to it.
  const taken = unique("Taken");
  await request.post("/api/characters", { data: { name: taken, appearance: "a cook" } });
  await wizard.getByText("Details", { exact: true }).click();
  const field = wizard.getByRole("textbox", { name: "Name", exact: true });
  await field.fill(taken);
  await wizard.getByRole("textbox", { name: "Appearance", exact: true }).fill("a sailor");
  await wizard.getByRole("button", { name: "Next", exact: true }).click();
  await wizard.getByRole("button", { name: "Create", exact: true }).click();
  await expect(wizard.getByText("Another character has this name.", { exact: true })).toBeVisible();
  const name = unique("Ada");
  await field.fill(name);
  await expect(wizard.getByText("Another character has this name.", { exact: true })).toBeHidden();
  await wizard.getByRole("button", { name: "Next", exact: true }).click();
  await wizard.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText(`Created ${name}`, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/characters\?q=/);
  await expect(page.getByRole("button", { name: `Edit ${name}`, exact: true })).toBeVisible();
});

test("Build Character makes one of Taste's cast into a pictured character, who can join the cast", async ({
  page,
  request,
}) => {
  const profile = "/api/plugins/taste/profile";
  const { preferences } = await (await request.get(profile)).json();
  const sketch = "a retired sailor with a silver beard";
  await request.patch(profile, { data: { cast: [sketch] } });
  await open(page, "/dream-settings/taste");
  await page.getByRole("button", { name: `More for ${sketch}`, exact: true }).click();
  await pick(page, "Build Character");
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  const pictures = wizard.getByRole("group", { name: "Pictures", exact: true });
  await expect(pictures.locator("img")).toHaveCount(6, { timeout: 20_000 });
  await wizard.getByText("Details", { exact: true }).click();
  const name = unique("Sailor");
  await wizard.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await wizard.getByRole("button", { name: "Next", exact: true }).click();
  await wizard.getByRole("button", { name: "Create", exact: true }).click();
  await expect(wizard).toBeHidden();

  await open(page, `/settings/characters?q=${encodeURIComponent(name)}`);
  await page.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  await pick(page, "Add to Taste Cast");
  await expect
    .poll(async () => (await (await request.get(profile)).json()).preferences.cast?.length)
    .toBeGreaterThan(1);
  await request.patch(profile, { data: { cast: preferences.cast ?? [] } });
});

test("A character made from References joins the draft @shared", async ({ page }) => {
  await open(page, "/create");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "References", exact: true });
  await picker.getByRole("button", { name: "Filters", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Filters", exact: true });
  await pickFilter(panel, "Source", "Characters");
  await closeFilters(panel);
  await picker.getByRole("button", { name: "New Character", exact: true }).click();
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  const description = wizard.getByRole("textbox", { name: "Description", exact: true });
  const randomise = wizard.getByRole("button", { name: "Randomise", exact: true });
  await randomise.click();
  await expect(description).toHaveValue(/ in their .+, wearing /);
  const rolled = await description.inputValue();
  await randomise.click();
  await expect(description).not.toHaveValue(rolled);
  await wizard.getByText("Details", { exact: true }).click();
  const name = unique("Ines");
  await wizard.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await wizard.getByRole("textbox", { name: "Appearance", exact: true }).fill(`${name}, tall`);
  await wizard.getByRole("button", { name: "Next", exact: true }).click();
  await wizard.getByRole("button", { name: "Create", exact: true }).click();
  await expect(wizard).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    `${name}, tall`,
  );
});

test("Picking a character attaches its core pictures, and its scene only when asked @shared", async ({
  page,
  request,
}) => {
  const [face, body, scene] = [
    await upload(request, `${unique("Face")}.png`, [200, 120, 90]),
    await upload(request, `${unique("Body")}.png`, [90, 200, 120]),
    await upload(request, `${unique("Scene")}.png`, [90, 120, 200]),
  ];
  const name = unique("Noor");
  await request.post("/api/characters", {
    data: { name, appearance: `${name}, short`, face, body, scene },
  });
  await open(page, "/create");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "References", exact: true });
  await picker.getByRole("button", { name: "Filters", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Filters", exact: true });
  await pickFilter(panel, "Source", "Characters");
  await closeFilters(panel);
  await picker.getByRole("button", { name, exact: true }).click();
  await picker.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  const row = (label: string) => page.getByRole("menuitemcheckbox", { name: label, exact: true });
  await expect(row("Face")).toBeChecked();
  await expect(row("Full Body")).toBeChecked();
  await expect(row("Scene")).not.toBeChecked();
  await row("Scene").click();
  await expect(row("Scene")).toBeChecked();
});
