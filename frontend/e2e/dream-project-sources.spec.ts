import { expect, open, test, unique, upload } from "./fixtures";
import { browser, civitaiPictures, openSource, showTab } from "./helpers-browse";

test("Civitai images added to a project import and show in its Sources, and Remove takes one out", async ({
  page,
  request,
}) => {
  const name = unique("Harbour");
  const created = await request.post("/api/plugins/dream/projects", {
    data: { name, brief: { description: "A harbour at dawn." }, enabled: true },
  });
  const project = (await created.json()) as { id: number };
  await civitaiPictures(page);
  const id = await upload(request, "civitai-source.png", [40, 120, 90]);
  const imported = await (await request.get(`/api/media/${id}`)).json();
  let arrive = () => {};
  const arrived = new Promise<void>((done) => (arrive = done));
  await page.route("**/api/plugins/civitai/media/*/import", async (route) => {
    await arrived;
    await route.fulfill({ json: imported });
  });
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await browser(page)
    .getByRole("button", { name: "Image by painter", exact: true })
    .first()
    .click();
  await page
    .getByRole("toolbar", { name: "Selection", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Add to Dream Project", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  await expect(page.getByText("Adding…", { exact: true })).toBeVisible();
  arrive();
  await expect(page.getByText(`Added to ${name}`)).toBeVisible();

  await open(page, `/dream-settings/projects?project=${project.id}`);
  const sheet = page.getByRole("dialog", { name, exact: true });
  await expect(sheet.getByText("What the project's ideas start from")).toBeVisible();
  await sheet.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(sheet.getByText("Sources", { exact: true })).toBeHidden();
});

test("Selected Reddit posts join a project together", async ({ page, request }) => {
  const name = unique("Heron");
  await request.post("/api/plugins/dream/projects", {
    data: { name, brief: { description: "Herons at dawn." }, enabled: true },
  });
  await openSource(page, "Reddit");
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  for (const title of ["A heron at dawn", "A slow egret"]) {
    const post = new RegExp(`^(?:\\d+ )?${title}`);
    await browser(page)
      .getByRole("link", { name: post })
      .or(browser(page).getByRole("button", { name: post }))
      .click();
  }
  await page
    .getByRole("toolbar", { name: "Selection", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Add to Dream Project", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  const added = page.getByText(`Added to ${name}`);
  await expect(added).toBeVisible();
  // On a phone it takes the top bar's place, all but its buttons, rather than half of it.
  expect(
    (await page.getByRole("status").filter({ has: added }).boundingBox())!.width,
  ).toBeGreaterThan(250);
});

test("Add & Try by Itself is on for a new project and stays off once turned off @shared", async ({
  page,
  request,
}) => {
  const name = unique("Kelp");
  const created = await request.post("/api/plugins/dream/projects", {
    data: { name, brief: { description: "A kelp forest." }, enabled: true },
  });
  const project = (await created.json()) as { id: number };
  await open(page, `/dream-settings/projects?project=${project.id}`);
  const sheet = page.getByRole("dialog", { name, exact: true });
  const trying = sheet.getByRole("switch", { name: "Add & Try by Itself", exact: true });
  await expect(trying).toBeChecked();
  await trying.press("Space");
  await expect(trying).not.toBeChecked();
  await expect
    .poll(
      async () =>
        (
          (await (await request.get(`/api/plugins/dream/projects/${project.id}`)).json()) as {
            tryOff: boolean;
          }
        ).tryOff,
    )
    .toBe(true);
});
