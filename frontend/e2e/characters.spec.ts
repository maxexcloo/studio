// The character wizard: from one picture to a named, described character with its pictures.
import { expect, holdFirst, open, solidPng, test, unique, upload } from "./fixtures";
import { pick, viewerAction, viewerReady } from "./helpers";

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
  // Two rounds of jobs, one after the other, but for the pictures made only by hand.
  await expect(pictures.locator("img")).toHaveCount(4, { timeout: 20_000 });
  await expect(create).toBeEnabled();

  // One is dropped, and nothing is saved until Create.
  await pictures.getByRole("button", { name: "Scene", exact: true }).click();
  await pick(page, "Remove");
  await expect(pictures.locator("img")).toHaveCount(3);
  const saved = async () =>
    ((await (await request.get("/api/characters")).json()) as Record<string, unknown>[]).find(
      (c) => c.name === name,
    );
  expect(await saved()).toBeUndefined();
  await create.click();
  await expect(wizard).toBeHidden();
  const character = (await saved())!;
  expect(character.appearance).toMatch(/short silver hair/);
  expect([character.face, character.body, character.turnaround].every(Boolean)).toBe(true);
  expect([character.angle, character.expressions, character.scene].some(Boolean)).toBe(false);

  // It goes back into the same steps to fill its gaps.
  await page.getByRole("button", { name: `Edit ${name}`, exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Character", exact: true });
  await edit.getByText("Pictures", { exact: true }).click();
  await edit.getByRole("button", { name: "Make", exact: true }).click();
  const kept = edit.getByRole("group", { name: "Pictures", exact: true });
  await expect(kept.locator("img")).toHaveCount(4);
  await kept.getByRole("button", { name: "Expressions", exact: true }).click();
  await pick(page, "Make");
  await expect(kept.locator("img")).toHaveCount(5);
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  const filled = (await saved())!;
  expect([filled.scene, filled.expressions].every(Boolean)).toBe(true);
});

test("An item's menu opened before the saved people load keeps its Character row @shared", async ({
  page,
  request,
}) => {
  const name = unique("Early");
  await request.post("/api/characters", { data: { name, appearance: "a baker" } });
  const id = await upload(request, `${unique("Early")}.png`, [70, 110, 160]);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/characters", async (route) => {
    await held;
    await route.continue();
  });
  await open(page, `/images/${id}`);
  await viewerReady(page);
  await viewerAction(page, "More");
  const row = page.getByRole("menuitem", { name: "Character", exact: true });
  await expect(row).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: "New Character…", exact: true })).toHaveCount(0);
  const place = await row.boundingBox();
  release();
  await expect(row).toBeEnabled();
  expect(await row.boundingBox()).toEqual(place);
  await row.click();
  await expect(page.getByRole("menuitem", { name, exact: true })).toBeVisible();
});

test("A character starts from an item's menu and keeps its place when closed @shared", async ({
  page,
  request,
}) => {
  const taken = unique("Taken");
  await request.post("/api/characters", { data: { name: taken, appearance: "a cook" } });
  const id = await upload(request, `${unique("Start")}.png`, [90, 120, 180]);
  await open(page, `/images/${id}`);
  await viewerReady(page);
  await viewerAction(page, "New Character…");
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await expect(wizard.locator(`img[src*="/${id}/"]`)).toBeVisible();
  await wizard.getByRole("textbox", { name: "Description", exact: true }).fill("a sailor");
  await wizard.getByRole("button", { name: "Close", exact: true }).click();
  await expect(wizard).toBeHidden();
  await viewerAction(page, "New Character…");
  await expect(wizard.getByRole("textbox", { name: "Description", exact: true })).toHaveValue(
    "a sailor",
  );

  // A name already taken goes back to it, and creating one says so, leading to it.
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
  await page.getByRole("button", { name: "Use in Composer", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue("a sailor");
});

test("An open Character submenu holds still while a person is saved elsewhere @shared", async ({
  page,
  request,
}) => {
  await request.post("/api/characters", { data: { name: unique("Held"), appearance: "a cook" } });
  const id = await upload(request, `${unique("Held")}.png`, [60, 120, 90]);
  await open(page, `/images/${id}`);
  await viewerReady(page);
  const row = (name: string) => page.getByRole("menuitem", { name, exact: true });
  await viewerAction(page, "More");
  await row("Character").click();
  const create = row("New Character…");
  await expect(create).toBeVisible();
  const place = await create.boundingBox();
  // First A–Z, so it would push every other row down.
  const name = unique("Aaa");
  const read = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/characters");
  await request.post("/api/characters", { data: { name, appearance: "a baker" } });
  await read;
  await page.evaluate(() => new Promise((shown) => requestAnimationFrame(() => setTimeout(shown))));
  expect(await create.boundingBox()).toEqual(place);
  await expect(row(name)).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await viewerAction(page, "More");
  await row("Character").click();
  await expect(row(name)).toBeVisible();
});

test("An item joins a saved character from its menu, and Cancel leaves them alone @shared", async ({
  page,
  request,
}) => {
  const face = await upload(request, `${unique("Face")}.png`, [200, 120, 90]);
  const id = await upload(request, `${unique("Joins")}.png`, [120, 90, 180]);
  const name = unique("Oona");
  await request.post("/api/characters", { data: { name, appearance: `${name}, tall`, face } });
  const saved = async () =>
    ((await (await request.get("/api/characters")).json()) as Record<string, unknown>[]).find(
      (c) => c.name === name,
    )!;
  await open(page, `/images/${id}`);
  await viewerReady(page);
  const wizard = page.getByRole("dialog", { name: "Edit Character", exact: true });
  const add = async () => {
    await viewerAction(page, "More");
    await page.getByRole("menuitem", { name: "Character", exact: true }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    await expect(wizard.getByRole("radio", { name: "Full Body", exact: true })).toBeChecked();
  };
  await add();
  await wizard.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(wizard).toBeHidden();
  expect((await saved()).body).toBeFalsy();

  await add();
  await wizard.getByRole("radio", { name: "Scene", exact: true }).click();
  await wizard.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(`Added to ${name}`, { exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/images/${id}$`));
  const now = await saved();
  expect([now.face, now.body ?? 0, now.scene]).toEqual([face, 0, id]);
});

test("A character made from the composer joins the draft @shared", async ({ page }) => {
  await open(page, "/create");
  await page.getByRole("button", { name: "Characters", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Characters", exact: true });
  await picker.getByRole("button", { name: "New Character", exact: true }).click();
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  const description = wizard.getByRole("textbox", { name: "Description", exact: true });
  const randomise = wizard.getByRole("button", { name: "Randomise", exact: true });
  await randomise.click();
  // The text model makes someone up, in place of whoever is described.
  await expect(description).toHaveValue(/wearing a navy wool peacoat$/);
  await description.fill("a sailor");
  await randomise.click();
  await expect(description).toHaveValue(/wearing a navy wool peacoat$/);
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
  await page.getByRole("button", { name: "Characters", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Characters", exact: true });
  await picker.getByRole("button", { name, exact: true }).click();
  await picker.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  const row = (label: string) => page.getByRole("menuitemcheckbox", { name: label, exact: true });
  await expect(row("Face")).toBeChecked();
  await expect(row("Full Body")).toBeChecked();
  await expect(row("Scene")).not.toBeChecked();
  await row("Scene").click();
  await expect(row("Scene")).toBeChecked();
});

const picture = {
  name: "late.png",
  mimeType: "image/png",
  buffer: solidPng(384, 512, [90, 90, 160]),
};

test("A picture still uploading for one character isn't put on the next @shared", async ({
  page,
}) => {
  await open(page, "/settings/characters");
  const start = page.getByRole("button", { name: "New Character", exact: true });
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await start.click();
  const upload = await holdFirst(page, (url) => url.pathname === "/api/reference-assets/upload");
  await wizard.getByLabel("Upload Picture", { exact: true }).setInputFiles(picture);
  await upload.asked;
  await wizard.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(wizard).toBeHidden();
  await start.click();
  await expect(wizard).toBeVisible();
  await upload.answer();
  await expect(wizard.locator("img")).toHaveCount(0);
});

test("A picture still uploading for one place isn't put in another @shared", async ({ page }) => {
  await open(page, "/settings/characters");
  await page.getByRole("button", { name: "New Character", exact: true }).click();
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await wizard.getByText("Pictures", { exact: true }).click();
  const choose = async (place: string) => {
    await wizard.getByRole("button", { name: place, exact: true }).click();
    await pick(page, "Choose…");
    return page.getByRole("dialog", { name: `Choose ${place}`, exact: true });
  };
  const face = await choose("Face");
  const upload = await holdFirst(page, (url) => url.pathname === "/api/reference-assets/upload");
  await face.getByLabel("Upload Files", { exact: true }).setInputFiles(picture);
  await upload.asked;
  await face.getByRole("button", { name: "Close", exact: true }).click();
  await expect(face).toBeHidden();
  const body = await choose("Full Body");
  await expect(body).toBeVisible();
  await upload.answer();
  await expect(body).toBeVisible();
  await expect(
    wizard
      .getByRole("group", { name: "Pictures", exact: true, includeHidden: true })
      .locator("img"),
  ).toHaveCount(0);
});

test("A character still being saved doesn't close the next one @shared", async ({ page }) => {
  await open(page, "/settings/characters");
  const start = page.getByRole("button", { name: "New Character", exact: true });
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await start.click();
  await wizard.getByText("Details", { exact: true }).click();
  const name = unique("Late");
  await wizard.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await wizard.getByRole("textbox", { name: "Appearance", exact: true }).fill("a sailor");
  await wizard.getByRole("button", { name: "Next", exact: true }).click();
  const save = await holdFirst(page, (url) => url.pathname === "/api/characters");
  await wizard.getByRole("button", { name: "Create", exact: true }).click();
  await save.asked;
  await wizard.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(wizard).toBeHidden();
  await start.click();
  const description = wizard.getByRole("textbox", { name: "Description", exact: true });
  await description.fill("a baker");
  await save.answer();
  await expect(page.getByRole("button", { name: `Edit ${name}`, includeHidden: true })).toHaveCount(
    1,
  );
  await expect(description).toHaveValue("a baker");
});

test("A character that isn't saved says so once its form has closed @shared", async ({ page }) => {
  await open(page, "/settings/characters");
  const start = page.getByRole("button", { name: "New Character", exact: true });
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await start.click();
  await wizard.getByText("Details", { exact: true }).click();
  const name = unique("Lost");
  await wizard.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await wizard.getByRole("textbox", { name: "Appearance", exact: true }).fill("a sailor");
  await wizard.getByRole("button", { name: "Next", exact: true }).click();
  const refused = Promise.withResolvers<void>();
  await page.route("**/api/characters", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await refused.promise;
    return route.fulfill({ status: 500, json: { error: "The disk is full" } });
  });
  await wizard.getByRole("button", { name: "Create", exact: true }).click();
  await wizard.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(wizard).toBeHidden();
  await start.click();
  const description = wizard.getByRole("textbox", { name: "Description", exact: true });
  await description.fill("a baker");
  refused.resolve();
  await expect(page.getByText(`${name} wasn't saved. The disk is full`)).toBeVisible();
  await expect(description).toHaveValue("a baker");
});

test("The last picture sent to a place keeps it, whichever lands last @shared", async ({
  page,
}) => {
  await open(page, "/settings/characters");
  await page.getByRole("button", { name: "New Character", exact: true }).click();
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  const path = "/api/reference-assets/upload";
  const input = wizard.getByLabel("Upload Picture", { exact: true });
  const slow = await holdFirst(page, (url) => url.pathname === path);
  await input.setInputFiles(picture);
  await slow.asked;
  await input.setInputFiles({
    ...picture,
    name: "newer.png",
    buffer: solidPng(384, 512, [9, 90, 9]),
  });
  const shown = wizard.getByRole("button", { name: "Picture", exact: true }).locator("img");
  await expect(shown).toBeVisible();
  const newer = await shown.getAttribute("src");
  await slow.answer();
  await expect(shown).toHaveAttribute("src", newer!);
});

test("A picture still uploading doesn't close the chooser opened again for its place @shared", async ({
  page,
}) => {
  await open(page, "/settings/characters");
  await page.getByRole("button", { name: "New Character", exact: true }).click();
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  const chooser = page.getByRole("dialog", { name: "Choose Picture", exact: true });
  const choose = async () => {
    await wizard.getByRole("button", { name: "Picture", exact: true }).click();
    await pick(page, "Choose…");
    await expect(chooser).toBeVisible();
  };
  await choose();
  const upload = await holdFirst(page, (url) => url.pathname === "/api/reference-assets/upload");
  await chooser.getByLabel("Upload Files", { exact: true }).setInputFiles(picture);
  await upload.asked;
  await chooser.getByRole("button", { name: "Close", exact: true }).click();
  await expect(chooser).toBeHidden();
  await choose();
  await upload.answer();
  await expect(chooser).toBeVisible();
});

test("A character still being written doesn't keep the next from being written @shared", async ({
  page,
}) => {
  await open(page, "/settings/characters");
  const start = page.getByRole("button", { name: "New Character", exact: true });
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  const describe = async (words: string) => {
    await start.click();
    await wizard.getByRole("textbox", { name: "Description", exact: true }).fill(words);
    await wizard.getByRole("button", { name: "Next", exact: true }).click();
  };
  const writing = await holdFirst(page, (url) => url.pathname === "/api/assistant", {
    name: "Late",
    text: "a late sailor",
  });
  await describe("a sailor");
  await writing.asked;
  await wizard.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(wizard).toBeHidden();
  await page.route("**/api/assistant", (route) =>
    route.fulfill({ json: { name: "Prompt", text: "a prompt baker" } }),
  );
  await describe("a baker");
  const appearance = wizard.getByRole("textbox", { name: "Appearance", exact: true });
  await expect(appearance).toHaveValue("a prompt baker");
  await writing.answer();
  await expect(appearance).toHaveValue("a prompt baker");
});

test("A character that wasn't saved doesn't say so again once opened again @shared", async ({
  page,
}) => {
  await open(page, "/settings/characters");
  const start = page.getByRole("button", { name: "New Character", exact: true });
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await start.click();
  await wizard.getByText("Details", { exact: true }).click();
  const name = unique("Lost");
  const named = wizard.getByRole("textbox", { name: "Name", exact: true });
  await named.fill(name);
  await wizard.getByRole("textbox", { name: "Appearance", exact: true }).fill("a sailor");
  await wizard.getByRole("button", { name: "Next", exact: true }).click();
  const refused = Promise.withResolvers<void>();
  await page.route("**/api/characters", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await refused.promise;
    return route.fulfill({ status: 500, json: { error: "The disk is full" } });
  });
  await wizard.getByRole("button", { name: "Create", exact: true }).click();
  // Close keeps the character for the next opening, where Cancel would drop them.
  await wizard.getByRole("button", { name: "Close", exact: true }).click();
  await expect(wizard).toBeHidden();
  await start.click();
  await expect(wizard).toBeVisible();
  refused.resolve();
  await expect(page.getByText(`${name} wasn't saved. The disk is full`)).toBeVisible();
  await expect(wizard.getByText("The disk is full", { exact: true })).toHaveCount(0);
});

test("A picture still uploading is kept though one sent after it is refused @shared", async ({
  page,
}) => {
  await open(page, "/settings/characters");
  await page.getByRole("button", { name: "New Character", exact: true }).click();
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  const input = wizard.getByLabel("Upload Picture", { exact: true });
  await page.route("**/api/reference-assets/upload", (route) =>
    route.fulfill({ json: [{ name: "broken.png", error: "It isn't a picture" }] }),
  );
  const good = await holdFirst(page, (url) => url.pathname === "/api/reference-assets/upload");
  await input.setInputFiles(picture);
  await good.asked;
  await input.setInputFiles({ ...picture, name: "broken.png" });
  await expect(page.getByText("It isn't a picture")).toBeVisible();
  await good.answer();
  await expect(
    wizard.getByRole("button", { name: "Picture", exact: true }).locator("img"),
  ).toBeVisible();
});
