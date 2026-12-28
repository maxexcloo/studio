import { expect, generate, open, solidPng, test, unique, upload } from "./fixtures";
import { openResults, selectionBar, tile } from "./helpers";

test("An item deleted elsewhere leaves the selection, and the rest are still collected @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A chosen buoy");
  const ids = (await generate(request, { prompt, count: 3 })).results;
  await openResults(page, prompt, 3);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const id of ids) await tile(page, id!).click();
  const bar = selectionBar(page);
  await expect(bar).toContainText("3 Selected");
  expect((await request.delete(`/api/media/${ids[0]}`)).ok()).toBe(true);
  await expect(bar).toContainText("2 Selected");
  await expect(bar.getByRole("button", { name: "Recreate", exact: true })).toBeVisible();
  const name = unique("Buoys");
  await tile(page, ids[1]!).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to Collection", exact: true }).click();
  await page.getByRole("menuitem", { name: "New Collection…", exact: true }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect
    .poll(async () => {
      const list = (await (await request.get("/api/gallery/collections")).json()) as {
        name: string;
        count: number;
      }[];
      return list.find((c) => c.name === name)?.count;
    })
    .toBe(2);
});

test("A file that can't be imported is named, and the rest still upload @shared", async ({
  page,
}) => {
  await open(page, "/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Upload Files…", exact: true }).click();
  const colour = () => [0, 1, 2].map(() => Math.floor(Math.random() * 256));
  const picture = () => ({
    buffer: solidPng(384, 512, colour()),
    mimeType: "image/png",
    name: `${unique("A sent kite")}.png`,
  });
  const imported: boolean[] = [];
  page.on("response", async (response) => {
    if (new URL(response.url()).pathname !== "/api/media/import") return;
    const [row] = (await response.json()) as { error?: string }[];
    imported.push(!row!.error);
  });
  await (
    await choosing
  ).setFiles([
    picture(),
    { buffer: Buffer.from("not a picture"), mimeType: "image/png", name: "broken.png" },
    picture(),
  ]);
  await expect(page.getByText(/^broken\.png: /)).toBeVisible();
  expect(imported).toEqual([true, false, true]);
});

test("A selection's Edit offers only what runs on every picture @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("An edited jetty");
  const ids = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const id of ids) await tile(page, id!).click();
  await selectionBar(page).getByRole("button", { name: "Edit", exact: true }).click();
  const row = (name: string) => page.getByRole("menuitem", { name, exact: true });
  await expect(row("Reference in Composer")).toBeVisible();
  // Each opens one picture, so on several only the last would show.
  await expect(row("Continue in Iterate")).toHaveCount(0);
  await expect(row("Edit in Composer")).toHaveCount(0);
  await expect(row("Custom…")).toHaveCount(0);
});

test("More Like This runs on the chosen pictures with a prompt, and is greyed when none has one @shared", async ({
  page,
  request,
}) => {
  const words = unique("A wordless beacon");
  const bare = await upload(request, `${words}.png`, [90, 60, 120]);
  const [made] = (await generate(request, { prompt: words })).results;
  // Images leaves uploads out but for a collection's.
  const { id } = await (
    await request.post("/api/gallery/collections", { data: { name: words } })
  ).json();
  await request.post(`/api/gallery/collections/${id}/media`, { data: { ids: [bare, made] } });
  await open(page, `/images?view=collection:${id}`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, bare).click();
  const recreate = selectionBar(page).getByRole("button", { name: "Recreate", exact: true });
  const row = page.getByRole("menuitem", { name: "More Like This", exact: true });
  await recreate.click();
  await expect(row).toBeDisabled();
  await page.keyboard.press("Escape");
  await tile(page, made!).click();
  await expect(selectionBar(page)).toContainText("2 Selected");
  await recreate.click();
  const asked: number[] = [];
  await page.route("**/api/plugins/chat/more", (route) => {
    asked.push((route.request().postDataJSON() as { id: number }).id);
    return route.fulfill({ json: { jobs: [] } });
  });
  await row.click();
  await expect.poll(() => asked).toEqual([made]);
});
