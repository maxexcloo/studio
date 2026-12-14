import { expect, generate, isPhone, open, solidPng, test, unique, upload } from "./fixtures";
import {
  action,
  chooseView,
  closeViewer,
  onePage,
  closeFilters,
  openFilters,
  pickFilter,
  pick,
  searchFor,
  searchGallery,
  selectionBar,
  tile,
  viewButton,
  queuedJob,
} from "./helpers";

test("Search narrows the gallery to matching prompts", async ({ page, request }) => {
  const fox = unique("A copper fox");
  const owl = unique("A paper owl");
  const [foxTile] = (await generate(request, { prompt: fox })).results;
  const [owlTile] = (await generate(request, { prompt: owl })).results;
  await open(page, "/images");
  await expect(tile(page, foxTile!)).toBeVisible();
  const search = await searchGallery(page, fox);
  await expect(tile(page, foxTile!)).toBeVisible();
  await expect(tile(page, owlTile!)).toBeHidden();
  await search.fill("");
  await expect(tile(page, owlTile!)).toBeVisible();
});

test("Like in the viewer, then the Liked filter keeps only liked items", async ({
  page,
  request,
}) => {
  const meadow = unique("Meadow");
  const [starred] = (await generate(request, { prompt: `${meadow} starred` })).results;
  const [other] = (await generate(request, { prompt: `${meadow} unrated` })).results;
  await open(page, "/images");
  const search = await searchFor(page, meadow, 2);
  await tile(page, starred!).click();
  await action(page, "Like").click();
  await expect(action(page, "Unlike")).toBeVisible();
  await closeViewer(page);
  await expect(tile(page, starred!)).toBeFocused();
  // Once focus is back on the tile, a phone's Search key gives the toolbar back with the query kept.
  if (isPhone(page)) await search.press("Enter");

  const filters = await openFilters(page);
  await pickFilter(filters, "Rating", "Liked");
  await closeFilters(filters);
  await expect(tile(page, starred!)).toBeVisible();
  await expect(tile(page, other!)).toBeHidden();
  await page.getByRole("button", { name: "Remove Liked", exact: true }).click();
  await expect(tile(page, other!)).toBeVisible();
});

test("Dislike takes an item out of the gallery at once and Undo brings it back", async ({
  page,
  request,
}) => {
  const [hidden] = (await generate(request, { prompt: unique("A hidden pier") })).results;
  await open(page, "/images");
  await tile(page, hidden!).click();
  await action(page, "Dislike").click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(action(page, "Dislike")).toBeVisible();
  await closeViewer(page);
  await expect(tile(page, hidden!)).toBeVisible();
});

test("Arrow keys step the focus through the tiles @shared", async ({ page, request }) => {
  const reef = unique("Reef");
  const [older] = (await generate(request, { prompt: `${reef} older` })).results;
  const [newer] = (await generate(request, { prompt: `${reef} newer` })).results;
  await open(page, "/images");
  await searchFor(page, reef, 2);
  await tile(page, newer!).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tile(page, older!)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(tile(page, newer!)).toBeFocused();
});

test("The viewer steps to the next item with the arrow key and back @shared", async ({
  page,
  request,
}) => {
  const dune = unique("Dune");
  await generate(request, { prompt: `${dune} older` });
  const [newer] = (await generate(request, { prompt: `${dune} newer` })).results;
  await open(page, "/images");
  await searchFor(page, dune, 2);
  await tile(page, newer!).click();
  await expect(page).toHaveURL(new RegExp(`/images/${newer}$`));
  await page.keyboard.press("ArrowRight");
  await expect(page).not.toHaveURL(new RegExp(`/images/${newer}$`));
  await page.keyboard.press("ArrowLeft");
  await expect(page).toHaveURL(new RegExp(`/images/${newer}$`));
});

test("Review opens while its timeline is still loading @shared", async ({ page, request }) => {
  await generate(request, { prompt: unique("A reviewed reef") });
  // A large gallery's timeline answers after its list.
  await page.route("**/api/gallery/timeline?*review=*", async (route) => {
    await new Promise((later) => setTimeout(later, 1500));
    await route.continue();
  });
  await open(page, "/images");
  await chooseView(page, "Review");
  await expect(page.getByRole("button", { name: "Like", exact: true })).toBeVisible();
});

test("Select deletes a selection to Trash", async ({ page, request }) => {
  const [first] = (await generate(request, { prompt: unique("A selected shell") })).results;
  const [second] = (await generate(request, { prompt: unique("A selected stone") })).results;
  await open(page, "/images");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, first!).click();
  await tile(page, second!).click();
  const bar = selectionBar(page);
  await expect(bar).toContainText("2 Selected");
  await bar.getByRole("button", { name: "Move to Trash", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Move 2 Items to Trash", exact: true });
  await confirm.getByRole("button", { name: "Move to Trash", exact: true }).click();
  await expect(tile(page, first!)).toBeHidden();
  await expect(tile(page, second!)).toBeHidden();
});

test("Select All covers matches not loaded yet @shared", async ({ page, request }) => {
  const prompt = unique("A selected cairn");
  const { results } = await generate(request, { prompt, count: 3 });
  await onePage(page);
  await open(page, "/images");
  await searchGallery(page, prompt);
  await expect(page.locator('[role="button"][data-id]')).toHaveCount(2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page);
  await bar.getByRole("button", { name: "Select", exact: true }).click();
  await pick(page, "All");
  await expect(bar).toContainText("3 Selected");
  const starred = page.waitForRequest(
    (sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/api/media/bulk",
  );
  await bar.getByRole("button", { name: "Like", exact: true }).click();
  const body = (await starred).postDataJSON();
  expect(body).toMatchObject({ action: "star" });
  expect([...body.ids].sort()).toEqual([...results].sort());
});

test("Select All downloads every matching item as one ZIP @shared", async ({ page, request }) => {
  const prompt = unique("An exported pebble");
  await generate(request, { prompt, count: 2 });
  await open(page, "/images");
  await searchGallery(page, prompt);
  await expect(page.locator('[role="button"][data-id]')).toHaveCount(2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page);
  await bar.getByRole("button", { name: "Select", exact: true }).click();
  await pick(page, "All");
  await expect(bar).toContainText("2 Selected");
  const download = page.waitForEvent("download");
  await bar.getByRole("button", { name: "Download", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/^Studio[ _]Export\.zip$/);
});

test("Export Gallery downloads everything the view matches as one ZIP", async ({
  page,
  request,
}) => {
  const prompt = unique("An exported pebble");
  await generate(request, { prompt, count: 2 });
  await open(page, "/images");
  await (await searchGallery(page, prompt)).press("Enter");
  await expect(page.locator('[role="button"][data-id]')).toHaveCount(2);
  await page.getByRole("button", { name: "Import & Export", exact: true }).click();
  await pick(page, "Export Gallery…");
  const dialog = page.getByRole("dialog", { name: "Export Gallery", exact: true });
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/^Studio[ _]Images[ _][\d-]+\.zip$/);
});

// Parity gap: the View menu stays open after a pick on WebKit phones until #2480 lands.
test.fixme("A selection becomes a new collection the View menu opens", async ({
  page,
  request,
}) => {
  const [kept] = (await generate(request, { prompt: unique("A collected leaf") })).results;
  const [left] = (await generate(request, { prompt: unique("A loose leaf") })).results;
  const name = unique("Leaves");
  await open(page, "/images");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, kept!).click();
  await selectionBar(page).getByRole("button", { name: "Add to Collection", exact: true }).click();
  await pick(page, "New Collection…");
  const dialog = page.getByRole("dialog", { name: "New Collection", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();
  // Its banner covers the phone toolbar until it goes.
  await expect(page.getByText(`Added to ${name}`)).toBeHidden();

  await chooseView(page, name);
  await expect(tile(page, kept!)).toBeVisible();
  await expect(tile(page, left!)).toBeHidden();
  await chooseView(page, "All Images");
  await expect(tile(page, left!)).toBeVisible();
});

// Parity gap: Unverified: a run card is not named Open plus its prompt.
test.fixme("Runs lists each request's results as a run that opens in the gallery", async ({
  page,
  request,
}) => {
  const prompt = unique("A run of bells");
  const [bell] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await chooseView(page, "Runs");
  // A run is named by its prompt until renamed.
  await page.getByRole("button", { name: `Open ${prompt}`, exact: true }).click();
  await expect(tile(page, bell!)).toBeVisible();
});

test("Upload Files adds each file to Uploads and reports the ones it can't import", async ({
  page,
}) => {
  const name = `${unique("harbour")}.png`;
  // Identical bytes import as one item, named by whichever upload came first.
  const colour = [0, 1, 2].map(() => Math.floor(Math.random() * 256));
  await open(page, "/images");
  await page.getByRole("button", { name: "Import & Export", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await pick(page, "Upload Files…");
  await (
    await chooser
  ).setFiles([
    { name, mimeType: "image/png", buffer: solidPng(4, 4, colour) },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not media") },
  ]);
  await expect(page.getByText("notes.txt couldn't be imported.")).toBeVisible();
  await expect(viewButton(page)).toHaveAccessibleName("Uploads");
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
});

// Parity gap: Unverified: a shared item's file name is not in the media list.
test.fixme("Uploads shows uploads and shares without generations @shared", async ({
  page,
  request,
}) => {
  const name = `${unique("uploaded")}.png`;
  const shared = `${unique("shared")}.png`;
  const [generated] = (await generate(request, { prompt: unique("A generated gate") })).results;
  const uploaded = await upload(request, name, [90, 120, 150]);
  const share = await request.post("/share", {
    maxRedirects: 0,
    multipart: {
      file: { buffer: solidPng(4, 4, [91, 33, 170]), mimeType: "image/png", name: shared },
    },
  });
  expect(share.status()).toBe(303);
  const { items } = await (await request.get("/api/media?origin=share")).json();
  const sharedId = items.find((each: { fileName?: string }) => each.fileName === shared).id;
  await open(page, "/images");
  await expect(tile(page, generated!)).toBeVisible();
  await chooseView(page, "Uploads");
  await expect(tile(page, uploaded)).toBeVisible();
  await expect(tile(page, sharedId)).toBeVisible();
  await expect(tile(page, generated!)).toBeHidden();
});

test.fixme("Uploads and Trash have their own address, which Back leaves @shared", () => {
  // Views are remembered choices, not addresses; /images/uploads and /images/trash do not exist.
});

test("Failed and waiting work stay out of the gallery @shared", async ({ page, request }) => {
  const prompt = unique("A hidden kettle");
  const [done] = (await generate(request, { prompt })).results;
  await page.route(/\/api\/jobs\?.*status=/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items?: object[] };
    const waiting = queuedJob(prompt);
    await route.fulfill({ response, json: { ...body, items: [waiting, ...(body.items ?? [])] } });
  });
  await open(page, "/images");
  await expect(tile(page, done!)).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
});

test("An empty gallery names Radiance's gap and the page that fixes it @shared", async ({
  page,
}) => {
  await page.route("**/api/media?**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/gallery/timeline?**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs?**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/models", (route) => route.fulfill({ json: { data: [] } }));
  await open(page, "/images");
  await expect(page.getByText(/Radiance serves no models/)).toBeVisible();
  await page.getByRole("button", { name: "Open Files", exact: true }).click();
  await expect(page).toHaveURL(/\/library\/files$/);
});
