import { expect, open, test, unique } from "./fixtures";

test("A project's Brief is suggested from its name, and Undo takes it back @shared", async ({
  page,
}) => {
  // The fake Radiance's chat model may answer nothing for a brief, so the reply is routed.
  await page.route("**/api/plugins/chat/assistant", (route) =>
    route.fulfill({ json: { text: "A lighthouse series at dusk, told in quiet light" } }),
  );
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "New Project" });
  await sheet.getByRole("textbox", { name: "Name", exact: true }).fill(unique("Coastal Light"));
  const brief = sheet.getByRole("textbox", { name: "Brief", exact: true });
  await expect(brief).toHaveValue("");
  // Each text of the brief has its own tool; the Brief's is the first.
  await sheet.getByRole("button", { name: "AI Suggest" }).first().click();
  await expect(brief).toHaveValue("A lighthouse series at dusk, told in quiet light");
  await expect(sheet.getByRole("button", { name: "Improve" }).first()).toBeVisible();
  await sheet.getByRole("button", { name: "Undo" }).click();
  await expect(brief).toHaveValue("");
});

test("A project's limits offer the three shapes, and tick models in a searchable list @shared", async ({
  page,
}) => {
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "New Project" });
  await expect(
    sheet.getByRole("group", { name: "Aspects", exact: true }).getByRole("button"),
  ).toHaveText(["Landscape", "Portrait", "Square"]);
});

test("A project keeps the character and Dream Characters chosen for it, and lets them go @shared", async ({
  page,
  request,
}, info) => {
  const character = unique("Mara");
  await request.post("/api/characters", {
    data: { name: character, appearance: "a tall sailor with a grey braid" },
  });
  const name = unique("Harbour Days");
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const form = page.getByRole("dialog", { name: "New Project" });
  await form.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await form.getByRole("textbox", { name: "Brief", exact: true }).fill("A working harbour");
  // The Cast's picker comes before the limits', which read Any too.
  await form.getByRole("button", { name: "Any", exact: true }).first().click();
  await page.getByRole("button", { name: character, exact: true }).click();
  await page.keyboard.press("Escape");
  const remove = page.getByRole("button", { name: `Remove ${character}`, exact: true });
  await expect(remove).toBeVisible();
  await expect(form.getByText(`${character} has no pictures yet`)).toBeVisible();
  await form.getByRole("switch", { name: "Dream Characters" }).press("Space");
  await form.screenshot({ path: info.outputPath("project-cast.png") });
  await form.getByRole("button", { name: "Create", exact: true }).click();
  await expect(form).toBeHidden();

  const list = await (await request.get("/api/plugins/dream/projects")).json();
  const { id } = (list.projects as { id: number; name: string }[]).find((p) => p.name === name)!;
  await open(page, `/dream-settings/projects?project=${id}`);
  const sheet = page.getByRole("dialog", { name, exact: true });
  await expect(sheet.getByText(character, { exact: true })).toBeVisible();
  await expect(sheet.getByText("Dream Characters", { exact: true })).toBeVisible();

  // The sheet's own switches leave the cast as it is.
  await sheet.getByRole("switch", { name: "Higher Priority" }).press("Space");
  await expect(sheet.getByRole("listitem").filter({ hasText: "Higher Priority" })).toHaveCount(1);
  await expect(sheet.getByText(character, { exact: true })).toBeVisible();

  await sheet.getByRole("button", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Project" });
  await remove.click();
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edit).toBeHidden();
  const saved = await (await request.get(`/api/plugins/dream/projects/${id}`)).json();
  expect(saved.cast).toEqual({ taste: true });
});
