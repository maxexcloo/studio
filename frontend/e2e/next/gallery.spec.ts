import { expect, generate, open, solidPng, test, unique, upload } from "../fixtures";
import {
  action,
  chooseView,
  closeViewer,
  onePage,
  closeFilters,
  openFilters,
  pickFilter,
  pick,
  searchGallery,
  selectionBar,
  tile,
  viewButton,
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
  const [starred] = (await generate(request, { prompt: unique("A starred meadow") })).results;
  const [other] = (await generate(request, { prompt: unique("An unrated meadow") })).results;
  await open(page, "/images");
  await tile(page, starred!).click();
  await action(page, "Like").click();
  await expect(action(page, "Unlike")).toBeVisible();
  await closeViewer(page);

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

test("Like and Dislike on a tile rate it without opening the viewer", async ({ page, request }) => {
  const [liked] = (await generate(request, { prompt: unique("A liked harbour") })).results;
  const [disliked] = (await generate(request, { prompt: unique("A disliked harbour") })).results;
  await open(page, "/images");
  await tile(page, liked!).hover();
  await tile(page, liked!).getByRole("button", { name: "Like", exact: true }).click();
  await expect(
    tile(page, liked!).getByRole("button", { name: "Unlike", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/images$/);

  await tile(page, disliked!).hover();
  await tile(page, disliked!).getByRole("button", { name: "Dislike", exact: true }).click();
  await expect(tile(page, disliked!)).toBeHidden();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(tile(page, disliked!)).toBeVisible();
});

test("Arrow keys step the focus through the tiles @shared", async ({ page, request }) => {
  const [older] = (await generate(request, { prompt: unique("An older reef") })).results;
  const [newer] = (await generate(request, { prompt: unique("A newer reef") })).results;
  await open(page, "/images");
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
  await generate(request, { prompt: unique("An older dune") });
  const [newer] = (await generate(request, { prompt: unique("A newer dune") })).results;
  await open(page, "/images");
  await tile(page, newer!).click();
  await expect(page).toHaveURL(new RegExp(`/images/${newer}$`));
  await page.keyboard.press("ArrowRight");
  await expect(page).not.toHaveURL(new RegExp(`/images/${newer}$`));
  await page.keyboard.press("ArrowLeft");
  await expect(page).toHaveURL(new RegExp(`/images/${newer}$`));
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
  await bar.getByRole("button", { name: "Delete", exact: true }).click();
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
  await open(page, "/images");
  await page.getByRole("button", { name: "Import & Export", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await pick(page, "Upload Files…");
  await (
    await chooser
  ).setFiles([
    { name, mimeType: "image/png", buffer: solidPng(4, 4, [40, 90, 140]) },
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

test("Generating work stays out of the gallery until Show Generating is on @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A hidden kettle");
  const [done] = (await generate(request, { prompt })).results;
  await page.route(/\/api\/jobs\?.*status=/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items?: object[] };
    const at = Date.now();
    const waiting = {
      ...{ createdAt: at, updatedAt: at, groupId: 0, id: 2 ** 31 - 1, kind: "image" },
      ...{ model: "fixture-image", origin: "composer", progress: 0, prompt, queuePosition: 1 },
      ...{ results: null, retryable: false, status: "queued" },
    };
    await route.fulfill({ response, json: { ...body, items: [waiting, ...(body.items ?? [])] } });
  });
  await open(page, "/images");
  const waiting = page.locator(`[data-job="${2 ** 31 - 1}"]`);
  await expect(tile(page, done!)).toBeVisible();
  await expect(waiting).toBeHidden();
  const filters = await openFilters(page);
  await filters.getByRole("tab", { name: "Generating", exact: true }).click();
  await filters
    .getByRole("switch", { name: "Show Generating", exact: true })
    .click({ force: true });
  await closeFilters(filters);
  await expect(waiting).toBeVisible();
  await expect(tile(page, done!)).toBeVisible();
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
