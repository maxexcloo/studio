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

test("A project offers each LoRA a Civitai image needs before it downloads, and Skip leaves it out @shared", async ({
  page,
  request,
}) => {
  const name = unique("Reed");
  const created = await request.post("/api/plugins/dream/projects", {
    data: { name, brief: { description: "Reeds in ink wash." }, enabled: true },
  });
  const project = (await created.json()) as { id: number };
  await civitaiPictures(page);
  // Installing needs studio-agent beside Radiance, which these tests run without.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  // No fixture model takes the image's base.
  await page.route("**/api/models", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const m of body.data) if (m.id === "fixture-cold") m.loraBases = ["Flux.1 D"];
    await route.fulfill({ response, json: body });
  });
  const id = await upload(request, "civitai-offer.png", [90, 40, 120]);
  const imported = await (await request.get(`/api/media/${id}`)).json();
  await page.route("**/api/plugins/civitai/media/*/import", (route) =>
    route.fulfill({ json: imported }),
  );
  const sent: unknown[] = [];
  await page.route("**/api/library/install", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { id: "1", name: "ink-wash.safetensors" } });
  });
  const add = async () => {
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
  };
  const sources = async () =>
    (
      (await (await request.get(`/api/plugins/dream/projects/${project.id}/sources`)).json()) as {
        sources: { kind: string; name?: string }[];
      }
    ).sources.map((s) => [s.kind, s.name ?? ""]);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await add();
  const offer = page.getByRole("dialog", { name: "Install Ink Wash", exact: true });
  await expect(offer.getByText("From Civitai", { exact: true })).toBeVisible();
  await offer.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(offer).toBeHidden();
  expect(sent).toEqual([]);
  expect(await sources()).toEqual([["image", ""]]);
  // Choosing a project ended the selection.
  await add();
  await offer.getByRole("button", { name: "Install", exact: true }).click();
  await expect(page.getByText(`Ink Wash joins ${name}`)).toBeVisible();
  expect(sent).toEqual([{ link: "https://civitai.com/models/7?modelVersionId=70", kind: "lora" }]);
  expect(await sources()).toContainEqual(["lora", "ink-wash"]);
  // A file from this device joins by its own name.
  await page.route("**/api/library/files/loras/**", (route) =>
    route.fulfill({ status: 201, json: {} }),
  );
  await add();
  await offer.getByLabel("Upload a File").setInputFiles({
    name: "ink-wash-mine.safetensors",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("weights"),
  });
  await offer.getByRole("button", { name: "Upload", exact: true }).click();
  await expect.poll(sources).toContainEqual(["lora", "ink-wash-mine"]);
  expect(sent).toHaveLength(1);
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
