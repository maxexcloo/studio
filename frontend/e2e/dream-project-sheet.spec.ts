import { expect, open, test, unique } from "./fixtures";
import { closeFilters, openFilters, pickFilter } from "./helpers";

test("A project's sheet retries results that fail to load and keeps its making and an undone change @shared", async ({
  page,
  request,
}, info) => {
  const name = unique("Tidal Pools");
  const created = await request.post("/api/plugins/dream/projects", {
    data: { name, brief: { description: "Rock pools at low tide." }, enabled: true },
  });
  const project = (await created.json()) as { id: number; version: number };
  await request.put(`/api/plugins/dream/projects/${project.id}`, {
    data: {
      name,
      brief: { description: "Rock pools at dusk." },
      enabled: true,
      version: project.version,
    },
  });

  // Another spec's Dream event reads the results again, which would bring them back before the press.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/events/, async (route) => {
    await held;
    await route.continue();
  });
  // A refusal, which shows at once: Studio reads a server error twice more, seconds apart, before it says so.
  let fail = true;
  await page.route("**/api/plugins/dream/projects/*/results*", (route) =>
    fail ? route.fulfill({ status: 400, json: { error: "Unavailable" } }) : route.continue(),
  );
  await open(page, `/dream-settings/projects?project=${project.id}`);
  const sheet = page.getByRole("dialog", { name, exact: true });
  const retry = sheet.getByRole("button", { name: "Try Again", exact: true });
  await expect(retry).toBeVisible();
  await sheet.screenshot({ path: info.outputPath("project-results-failed.png") });
  fail = false;
  await retry.click();
  await expect(sheet.getByText("No Results", { exact: true })).toBeVisible();
  release();

  const changes = sheet.getByRole("listitem");
  await expect(changes.filter({ hasText: "Created" })).toHaveCount(1);
  await changes
    .filter({ hasText: "Creative Brief" })
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await expect(changes.filter({ hasText: "Undone" })).toHaveCount(1);
  await expect(changes.filter({ hasText: "Created" })).toHaveCount(1);
  await sheet.screenshot({ path: info.outputPath("project-changes.png") });
});

test("A deleted project comes back as it was, from Undo and from Deleted @shared", async ({
  page,
  request,
}) => {
  const name = unique("Quiet Harbour");
  await request.post("/api/plugins/dream/projects", {
    data: { name, brief: { description: "Boats at rest." }, enabled: true },
  });
  await open(page, "/dream-settings/projects");
  const card = page.getByRole("article").filter({ hasText: name });
  const remove = async () => {
    await card.getByRole("button", { name: `More for ${name}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await expect(card).toBeHidden();
  };
  // Its switch saves from the card too.
  const enabled = card.getByRole("switch", { name: "Enabled" });
  await enabled.press("Space");
  await expect(card.getByText("Disabled", { exact: true })).toBeVisible();
  await enabled.press("Space");
  await expect(card.getByText("Disabled", { exact: true })).toHaveCount(0);
  await remove();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(card.getByRole("switch", { name: "Enabled" })).toBeChecked();

  await remove();
  const panel = await openFilters(page);
  await pickFilter(panel, "Status", "Deleted");
  await closeFilters(panel);
  await card.getByRole("link", { name, exact: true }).click();
  const sheet = page.getByRole("dialog", { name, exact: true });
  await sheet.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(sheet.getByRole("switch", { name: "Enabled" })).toBeChecked();
});

test("A project whose allowed models are all gone says so on its card and sheet @shared", async ({
  page,
  request,
}) => {
  const name = unique("Lost Harbour");
  const created = await request.post("/api/plugins/dream/projects", {
    data: {
      name,
      brief: { description: "A harbour at dawn." },
      constraints: { models: ["retired-model"] },
      enabled: false,
    },
  });
  const { id } = (await created.json()) as { id: number };
  await open(page, "/dream-settings/projects");
  const card = page.getByRole("article").filter({ hasText: name });
  await expect(card.getByText("No Allowed Model Available", { exact: true })).toBeVisible();
  await open(page, `/dream-settings/projects?project=${id}`);
  const sheet = page.getByRole("dialog", { name, exact: true });
  await expect(sheet.getByText("No Allowed Model Available", { exact: true })).toBeVisible();
});
