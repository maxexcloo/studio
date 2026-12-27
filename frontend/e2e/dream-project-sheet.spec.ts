import { expect, open, test, unique } from "./fixtures";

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

  let fail = true;
  await page.route("**/api/plugins/dream/projects/*/results*", (route) =>
    fail ? route.fulfill({ status: 500, json: { error: "Unavailable" } }) : route.continue(),
  );
  await open(page, `/dream-settings/projects?project=${project.id}`);
  const sheet = page.getByRole("dialog", { name, exact: true });
  const retry = sheet.getByRole("button", { name: "Try Again", exact: true });
  await expect(retry).toBeVisible();
  await sheet.screenshot({ path: info.outputPath("project-results-failed.png") });
  fail = false;
  await retry.click();
  await expect(sheet.getByText("No Results", { exact: true })).toBeVisible();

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
