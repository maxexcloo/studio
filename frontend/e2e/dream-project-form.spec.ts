import { expect, holdFirst, open, test, unique } from "./fixtures";
import { pick } from "./helpers";
import { createChat, openChat } from "./helpers-chat";

test("A project's Brief is suggested from its name, and Undo takes it back @shared", async ({
  page,
}) => {
  // The fake Radiance's chat model may answer nothing for a brief, so the reply is routed.
  await page.route("**/api/assistant", (route) =>
    route.fulfill({ json: { text: "A lighthouse series at dusk, told in quiet light" } }),
  );
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "New Project" });
  await sheet.getByRole("button", { name: "More Options", exact: true }).click();
  await sheet.getByRole("textbox", { name: "Name", exact: true }).fill(unique("Coastal Light"));
  const brief = sheet.getByRole("textbox", { name: "What Should Dream Explore?", exact: true });
  await expect(brief).toHaveValue("");
  // Each text of the brief has its own tool; the Brief's is the first.
  await sheet.getByRole("button", { name: "AI Suggest" }).first().click();
  await expect(brief).toHaveValue("A lighthouse series at dusk, told in quiet light");
  await expect(sheet.getByRole("button", { name: "Improve" }).first()).toBeVisible();
  await sheet.getByRole("button", { name: "Undo" }).click();
  await expect(brief).toHaveValue("");
});

test("A project is made from one sentence, which names it, and keeps its options folded @shared", async ({
  page,
}, info) => {
  const name = unique("Quiet Quays");
  await page.route("**/api/assistant", (route) => route.fulfill({ json: { text: name } }));
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const form = page.getByRole("dialog", { name: "New Project" });
  await expect(form.getByRole("textbox")).toHaveCount(1);
  await expect(form.getByText("Generation Limits", { exact: true })).toBeHidden();
  await form.screenshot({ path: info.outputPath("project-new.png") });
  await form.getByRole("textbox").fill("Empty quays before anyone is up");
  await form.getByRole("button", { name: "Create", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
});

test("A chat starts a project from its menu, with its brief written from the chat @shared", async ({
  page,
  request,
}) => {
  const { id, title } = await createChat(request, "Harbour Ideas");
  const name = unique("Harbour Ideas");
  await page.route("**/api/assistant", (route) => {
    const { action, prompt } = route.request().postDataJSON();
    if (action === "brief") expect(prompt).toContain(title);
    return route.fulfill({ json: { text: action === "name" ? name : "Harbours after rain" } });
  });
  await openChat(page, { id, title });
  await page.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Dream Project");
  await page.getByRole("menuitem", { name: "New Project…", exact: true }).click();
  const form = page.getByRole("dialog", { name: "New Project", exact: true });
  await expect(form.getByRole("textbox")).toHaveValue("Harbours after rain");
  const attached = page.waitForRequest(
    (r) => r.method() === "PUT" && r.url().endsWith(`/dream/chats/${id}`),
  );
  await form.getByRole("button", { name: "Create", exact: true }).click();
  await attached;
});

test("A project's limits offer the three shapes, and tick models in a searchable list @shared", async ({
  page,
}) => {
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "New Project" });
  await sheet.getByRole("button", { name: "More Options", exact: true }).click();
  await expect(
    sheet.getByRole("group", { name: "Aspects", exact: true }).getByRole("button"),
  ).toHaveText(["Landscape", "Portrait", "Square"]);
});

test("A project keeps the character chosen for it, and lets them go @shared", async ({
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
  await form.getByRole("button", { name: "More Options", exact: true }).click();
  await form.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await form
    .getByRole("textbox", { name: "What Should Dream Explore?", exact: true })
    .fill("A working harbour");
  // The Cast's picker comes before the limits', which read Any too.
  await form.getByRole("button", { name: "Any", exact: true }).first().click();
  await page.getByRole("button", { name: character, exact: true }).click();
  await page.keyboard.press("Escape");
  const remove = page.getByRole("button", { name: `Remove ${character}`, exact: true });
  await expect(remove).toBeVisible();
  await form.screenshot({ path: info.outputPath("project-cast.png") });
  await form.getByRole("button", { name: "Create", exact: true }).click();
  await expect(form).toBeHidden();

  const list = await (await request.get("/api/plugins/dream/projects")).json();
  const { id } = (list.projects as { id: number; name: string }[]).find((p) => p.name === name)!;
  await open(page, `/dream-settings/projects?project=${id}`);
  const sheet = page.getByRole("dialog", { name, exact: true });
  await expect(sheet.getByText(character, { exact: true })).toBeVisible();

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
  expect(saved.cast?.characters ?? []).toEqual([]);
});

test("A project still being named doesn't change or close the next one @shared", async ({
  page,
}) => {
  const name = unique("Late Quays");
  await open(page, "/dream-settings/projects");
  const start = page.getByRole("button", { name: "New Project", exact: true });
  const form = page.getByRole("dialog", { name: "New Project" });
  const brief = form.getByRole("textbox", { name: "What Should Dream Explore?", exact: true });
  await start.click();
  await brief.fill("Empty quays before anyone is up");
  const naming = await holdFirst(page, (url) => url.pathname === "/api/assistant", { text: name });
  await form.getByRole("button", { name: "Create", exact: true }).click();
  await naming.asked;
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(form).toBeHidden();
  await start.click();
  await brief.fill("Boats at rest");
  await naming.answer();
  await expect(page.getByRole("link", { name, exact: true, includeHidden: true })).toHaveCount(1);
  await expect(brief).toHaveValue("Boats at rest");
});

test("A project that can't be named says so once its form has closed @shared", async ({ page }) => {
  await open(page, "/dream-settings/projects");
  const start = page.getByRole("button", { name: "New Project", exact: true });
  const form = page.getByRole("dialog", { name: "New Project" });
  const brief = form.getByRole("textbox", { name: "What Should Dream Explore?", exact: true });
  await start.click();
  await brief.fill("Empty quays before anyone is up");
  const refused = Promise.withResolvers<void>();
  await page.route("**/api/assistant", async (route) => {
    await refused.promise;
    return route.fulfill({ status: 400, json: { error: "No text model is running" } });
  });
  await form.getByRole("button", { name: "Create", exact: true }).click();
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(form).toBeHidden();
  await start.click();
  await brief.fill("Boats at rest");
  refused.resolve();
  await expect(
    page.getByText("The new project wasn't saved. No text model is running"),
  ).toBeVisible();
  await expect(brief).toHaveValue("Boats at rest");
});
