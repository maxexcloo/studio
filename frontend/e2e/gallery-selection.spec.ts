import { expect, generate, open, solidPng, test, unique } from "./fixtures";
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
