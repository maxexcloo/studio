import type { Page } from "@playwright/test";

import {
  expect,
  generate,
  holdFirst,
  isPhone,
  open,
  solidPng,
  test,
  unique,
  upload,
} from "./fixtures";
import { openResults, searchFor, selectionBar, tile } from "./helpers";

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
  const picture = () => ({
    buffer: solidPng(384, 512),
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
  await page.route("**/api/assistant/more", (route) => {
    asked.push((route.request().postDataJSON() as { id: number }).id);
    return route.fulfill({ json: { jobs: [] } });
  });
  await row.click();
  await expect.poll(() => asked).toEqual([made]);
});

/** Presses All with its answer held; the returned function lets it arrive and be drawn. */
const holdAll = async (page: Page) => {
  const listing = await holdFirst(
    page,
    (url) => url.pathname === "/api/media" && url.searchParams.has("ids"),
  );
  await selectionBar(page).getByRole("button", { name: "All", exact: true }).click();
  await listing.asked;
  return listing.answer;
};

test("All answering after the search changed selects nothing from the old one @shared", async ({
  page,
  request,
}) => {
  const [first, second] = [unique("A late lantern"), unique("A new lantern")];
  await generate(request, { prompt: first, count: 3 });
  const [shown] = (await generate(request, { prompt: second })).results;
  await openResults(page, first, 3);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const answer = await holdAll(page);
  await searchFor(page, second, 1);
  await answer();
  await tile(page, shown!).click();
  await expect(selectionBar(page)).toContainText("1 Selected");
});

test("All says it is waiting until its answer, and says why when there is none @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A patient lantern");
  await generate(request, { prompt, count: 3 });
  await openResults(page, prompt, 3);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page),
    all = bar.getByRole("button", { name: "All", exact: true });
  const answer = await holdAll(page);
  await expect(all).toBeDisabled();
  await expect(bar.getByRole("status")).toHaveAttribute("aria-busy", "true");
  await answer();
  await expect(bar).toContainText("3 Selected");
  await expect(bar.getByRole("status")).not.toHaveAttribute("aria-busy");
  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();

  await page.route(
    (url) => url.pathname === "/api/media" && url.searchParams.has("ids"),
    (route) => route.fulfill({ status: 400, json: { error: "The gallery can't be read" } }),
  );
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await all.click();
  await expect(page.getByText("The gallery can't be read", { exact: true })).toBeVisible();
  await expect(bar).toContainText("0 Selected");
  await expect(all).toBeEnabled();
});

test("Delete removes only the items it asked about, though All answers before it is confirmed @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A spared lantern");
  const [chosen, ...rest] = (await generate(request, { prompt, count: 3 })).results;
  await openResults(page, prompt, 3);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, chosen!).click();
  const answer = await holdAll(page);
  await selectionBar(page).getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Delete Item", exact: true });
  await expect(dialog).toBeVisible();
  await answer();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(tile(page, chosen!)).toHaveCount(0);
  for (const id of rest) expect((await request.get(`/api/media/${id}`)).status()).toBe(200);
});

test("An item chosen while others are animated stays selected after it @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A moving lantern");
  const [first, second] = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, first!).click();
  const animating = await holdFirst(page, (url) => url.pathname === "/api/assistant/animate", {
    jobs: [],
    prompts: [],
  });
  const bar = selectionBar(page);
  await bar.getByRole("button", { name: "Animate", exact: true }).click();
  await page
    .getByRole("menuitem")
    .filter({ hasText: /^Best Fit/ })
    .click();
  await animating.asked;
  await tile(page, second!).click();
  await expect(bar).toContainText("2 Selected");
  await animating.answer();
  await expect(bar).toContainText("1 Selected");
});

test("An item chosen while others leave a collection stays selected after it @shared", async ({
  page,
  request,
}) => {
  const words = unique("A kept lantern");
  const [first, second] = (await generate(request, { prompt: words, count: 2 })).results;
  const { id } = await (
    await request.post("/api/gallery/collections", { data: { name: words } })
  ).json();
  await request.post(`/api/gallery/collections/${id}/media`, { data: { ids: [first, second] } });
  await open(page, `/images?view=collection:${id}`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, first!).click();
  const removing = await holdFirst(page, (url) => url.pathname.endsWith(`/${id}/media`));
  const bar = selectionBar(page);
  await bar.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add to Collection", exact: true }).click();
  await page.getByRole("menuitem", { name: "Remove From Collection", exact: true }).click();
  await removing.asked;
  await tile(page, second!).click();
  await removing.answer();
  await expect(tile(page, first!)).toHaveCount(0);
  await expect(bar).toContainText("1 Selected");
});

test("Items chosen while a phone shares others stay selected after it", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Only a phone shares files.");
  await page.addInitScript(() => {
    const sheet = Promise.withResolvers<void>();
    Object.assign(window, { closeSheet: sheet.resolve });
    Object.assign(navigator, {
      canShare: () => true,
      share: () => {
        document.title = "Sharing";
        return sheet.promise;
      },
    });
  });
  const prompt = unique("A shared lantern");
  const [first, second] = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, first!).click();
  const bar = selectionBar(page);
  await bar.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Share…", exact: true }).tap();
  await expect(page).toHaveTitle("Sharing");
  await tile(page, second!).click();
  await expect(bar).toContainText("2 Selected");
  await page.evaluate(() => (window as unknown as { closeSheet: () => void }).closeSheet());
  await expect(bar).toContainText("1 Selected");
});
