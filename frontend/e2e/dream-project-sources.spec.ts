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
  await page.route("**/api/plugins/civitai/media/*/import", (route) =>
    route.fulfill({ json: imported }),
  );
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await browser(page)
    .getByRole("button", { name: "Image by painter", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Add to Project", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
  await expect(page.getByText(`Added to ${name}`)).toBeVisible();

  await open(page, `/dream-settings/projects?project=${project.id}`);
  const sheet = page.getByRole("dialog", { name, exact: true });
  await expect(sheet.getByText("What the project's ideas start from")).toBeVisible();
  await sheet.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(sheet.getByText("Sources", { exact: true })).toBeHidden();
});
