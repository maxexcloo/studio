import {
  expect,
  generate,
  isPhone,
  open,
  randomColour,
  solidPng,
  test,
  unique,
  upload,
} from "./fixtures";
import {
  action,
  chooseView,
  closeFilters,
  closeViewer,
  listOnly,
  onePage,
  openFilters,
  openResults,
  pick,
  pickFilter,
  queuedJob,
  searchFor,
  searchGallery,
  searchMedia,
  selectionBar,
  shown,
  tile,
  viewButton,
  viewerReady,
} from "./helpers";

test("Search narrows the gallery to matching prompts", async ({ page, request }) => {
  const fox = unique("A copper fox");
  const owl = unique("A paper owl");
  const [foxTile] = (await generate(request, { prompt: fox })).results;
  const [owlTile] = (await generate(request, { prompt: owl })).results;
  await listOnly(page, request, [foxTile!, owlTile!]);
  await open(page, "/images");
  await expect(tile(page, foxTile!)).toBeVisible();
  await expect(tile(page, owlTile!)).toBeVisible();
  const search = await searchGallery(page, fox);
  await expect(tile(page, foxTile!)).toBeVisible();
  await expect(tile(page, owlTile!)).toBeHidden();
  await search.fill("");
  await expect(tile(page, owlTile!)).toBeVisible();
  await expect(tile(page, foxTile!)).toBeVisible();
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
  await expect(action(page, "Undo Like")).toBeVisible();
  await closeViewer(page);
  await expect(tile(page, starred!)).toBeFocused();
  // Once focus is back on the tile, a phone's Search key gives the toolbar back with the query kept.
  if (isPhone(page)) await search.press("Enter");

  const filters = await openFilters(page);
  await pickFilter(filters, "Rating", "Liked");
  await closeFilters(filters);
  await expect(tile(page, starred!)).toBeVisible();
  await expect(tile(page, other!)).toBeHidden();
  await expect(viewButton(page)).toHaveText(/^Found\s*1$/);
  await expect(page.getByRole("button", { name: "Remove Liked", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Reset Filters", exact: true }).click();
  await expect(tile(page, other!)).toBeVisible();
  // The search stays.
  await expect(viewButton(page)).toHaveText(/^Found\s*2$/);

  // The View menu's Liked lists the same.
  await chooseView(page, "Liked");
  await expect(tile(page, other!)).toBeHidden();
  await expect(tile(page, starred!)).toBeVisible();
  // All drops the search too, so the tile may sit below other workers' results: the count tells.
  await chooseView(page, "All");
  await expect(viewButton(page)).toHaveText(/^All/);
});

test("Dislike takes an item out of the gallery and Undo Dislike brings it back", async ({
  page,
  request,
}) => {
  const prompt = unique("A hidden pier");
  const [hidden] = (await generate(request, { prompt })).results;
  await openResults(page, prompt);
  await tile(page, hidden!).click();
  await action(page, "Dislike").click();
  await action(page, "Undo Dislike").click();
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
  await viewerReady(page);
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
  await expect(action(page, "Like")).toBeVisible();
});

test("Select deletes a selection after asking", async ({ page, request }) => {
  const prompt = unique("A selected shell");
  const [first, second] = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, first!).click();
  await tile(page, second!).click();
  const bar = selectionBar(page);
  await expect(bar).toContainText("2 Selected");
  // Delete is the last row of ⋯, away from Dislike.
  await expect(bar.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await bar.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menuitem").last()).toHaveText("Delete");
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete 2 Items", exact: true });
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(tile(page, first!)).toBeHidden();
  await expect(tile(page, second!)).toBeHidden();
});

test("A phone's selection bar holds the create actions on its one row", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page));
  await page.setViewportSize({ width: 320, height: 640 });
  const prompt = unique("A narrow shell");
  const [first] = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page);
  const { height } = (await bar.boundingBox())!;
  await tile(page, first!).click();
  await expect(bar).toContainText("1 Selected");
  for (const name of ["Animate", "Edit", "Recreate", "Upscale", "Like", "Dislike", "More"])
    await expect(bar.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  expect((await bar.boundingBox())!.height).toBe(height);
  await bar.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Select All");
  await expect(bar).toContainText("2 Selected");
});

test("A change of search empties the selection", async ({ page, request }) => {
  const prompt = unique("A selected reed");
  const ids = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const id of ids) await tile(page, id!).click();
  const bar = selectionBar(page);
  await expect(bar).toContainText("2 Selected");
  await searchGallery(page, `${prompt} elsewhere`);
  await expect(bar).toContainText("0 Selected");
  await bar.getByRole("button", { name: "Exit Selection", exact: true }).click();
  await expect(bar).toBeHidden();
});

test("Animate on a selection writes every item's motion in one request, named meanwhile @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A selected lantern");
  const ids = (await generate(request, { prompt, count: 2 })).results;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const bodies: { ids: number[] }[] = [];
  await page.route("**/api/assistant/animate", async (route) => {
    bodies.push(route.request().postDataJSON());
    await held;
    await route.fulfill({ json: { prompts: [], jobs: [] } });
  });
  await openResults(page, prompt, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const id of ids) await tile(page, id!).click();
  const bar = selectionBar(page);
  await expect(bar).toContainText("2 Selected");
  const animate = async () => {
    await bar.getByRole("button", { name: "Animate", exact: true }).click();
    // The folders lead, above the templates in none.
    await expect(
      page.getByRole("menuitem").filter({ hasText: /^(Best Fit|Surprise Me|Action & Story)/ }),
    ).toHaveText([/^Action & Story/, /^Best Fit/, /^Surprise Me/]);
    await page.getByRole("menuitem", { name: "More in Action & Story", exact: true }).click();
    await pick(page, "Come Alive");
  };
  await animate();
  await expect.poll(() => bodies.length).toBe(1);
  expect([...bodies[0]!.ids].sort()).toEqual([...ids].sort());
  // A second tap while the motion is written asks for nothing more.
  await animate();
  await expect(bar).toContainText("0 Selected");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, ids[0]!).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Writing Motion…", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  release();
  await tile(page, ids[0]!).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Animate", exact: true })).toBeVisible();
  expect(bodies).toHaveLength(1);
});

test("Select takes effect before its bar's code arrives @shared", async ({ page, request }) => {
  const prompt = unique("An early pick");
  const [id] = (await generate(request, { prompt })).results;
  let arrive = () => {};
  const held = new Promise<void>((resolve) => (arrive = resolve));
  await page.route(/\/assets\/selection-[\w-]{8}\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await openResults(page, prompt);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, id!).click();
  await expect(tile(page, id!)).toHaveAttribute("aria-pressed", "true");
  arrive();
  await expect(selectionBar(page)).toContainText("1 Selected");
});

test("Select All covers matches not loaded yet @shared", async ({ page, request }) => {
  const prompt = unique("A selected cairn");
  const { results } = await generate(request, { prompt, count: 3 });
  await onePage(page);
  await open(page, "/images");
  // One page shows two tiles searched or not, so Select All waits for the media search response itself.
  await searchMedia(page, prompt);
  await expect(page.locator(`a[data-id]${shown}`)).toHaveCount(2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page);
  await bar.getByRole("button", { name: "All", exact: true }).click();
  await expect(bar).toContainText("3 Selected");
  // The item past the loaded page is read, so the actions that run on each item stay.
  await expect(bar.getByRole("button", { name: "Recreate", exact: true })).toBeVisible();
  const starred = page.waitForRequest(
    (sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/api/media/bulk",
  );
  await bar.getByRole("button", { name: "Like", exact: true }).click();
  const body = (await starred).postDataJSON();
  expect(body).toMatchObject({ action: "star" });
  expect([...body.ids].sort()).toEqual([...results].sort());
});

test("Select All's Like reaches every match, past what one request may name @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A counted shell");
  await generate(request, { prompt, count: 100 });
  await generate(request, { prompt, count: 1 });
  await open(page, "/images");
  await searchMedia(page, prompt);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page);
  await bar.getByRole("button", { name: "All", exact: true }).click();
  await expect(bar).toContainText("101 Selected");
  await bar.getByRole("button", { name: "Like", exact: true }).click();
  await expect
    .poll(
      async () =>
        (
          (await (
            await request.get(
              `/api/media?${new URLSearchParams({ q: prompt, verdict: "star", ids: "true" })}`,
            )
          ).json()) as { ids?: number[] }
        ).ids?.length,
    )
    .toBe(101);
});

test("Select All downloads every matching item as one ZIP, loaded or not @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("An exported pebble");
  await generate(request, { prompt, count: 3 });
  await onePage(page);
  await open(page, "/images");
  await searchMedia(page, prompt);
  await expect(page.locator(`a[data-id]${shown}`)).toHaveCount(2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page);
  await bar.getByRole("button", { name: "All", exact: true }).click();
  await expect(bar).toContainText("3 Selected");
  const download = page.waitForEvent("download");
  await bar.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Download");
  expect((await download).suggestedFilename()).toMatch(/^Studio[ _]Export\.zip$/);
});

test("A selection's open menu stays as a new result pushes one of its items off the loaded page @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A pushed pebble");
  await generate(request, { prompt, count: 3 });
  await onePage(page);
  await open(page, "/images");
  await searchMedia(page, prompt);
  await expect(page.locator(`a[data-id]${shown}`)).toHaveCount(2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = selectionBar(page);
  await bar.getByRole("button", { name: "All", exact: true }).click();
  const recreate = bar.getByRole("button", { name: "Recreate", exact: true });
  await recreate.click();
  const menu = page.getByRole("menu", { name: "Recreate", exact: true });
  await expect(menu).toBeVisible();
  // The item pushed off is read again, which is held here while the menu is looked at.
  let answer!: () => void, asked!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  const reading = new Promise<void>((resolve) => (asked = resolve));
  await page.route(/\/api\/media\?id=/, async (route) => {
    asked();
    await held;
    await route.fallback();
  });
  const [added] = (await generate(request, { prompt })).results;
  await reading;
  await expect(tile(page, added!)).toBeAttached();
  await expect(menu).toBeVisible();
  const read = page.waitForResponse(/\/api\/media\?id=/);
  answer();
  await read;
  await expect(menu).toBeVisible();
  await expect(bar).toContainText("3 Selected");
});

test("Account's Export Gallery downloads the whole gallery as one ZIP", async ({
  page,
  request,
}) => {
  await generate(request, { prompt: unique("An exported pebble") });
  await open(page, "/settings/account");
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Export", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/^Studio[ _]Gallery[ _][\d-]+\.zip$/);
});

test("Runs folds each request's results into one tile that deals them out in place and folds them again", async ({
  page,
  request,
}) => {
  const bells = (await generate(request, { prompt: unique("A run of bells"), count: 3 })).results;
  const newest = Math.max(...bells);
  const others = bells.filter((id) => id !== newest);
  await listOnly(page, request, bells);
  await open(page, "/images");
  await chooseView(page, "Runs");
  // The run's newest item stands for it, with its count.
  const pile = tile(page, newest);
  await expect(pile.getByLabel("3 Items", { exact: true })).toBeVisible();
  for (const id of others) await expect(tile(page, id)).toHaveCount(0);
  // Its items deal out after it in the same grid, in Runs still.
  await pile.click();
  await expect(pile).toHaveAttribute("aria-expanded", "true");
  for (const id of others) await expect(tile(page, id)).toBeVisible();
  await expect(viewButton(page)).toHaveAccessibleName(/^Runs/);
  // Its own item opens from there as the others do, and its Close and Escape each fold it.
  await pile.click();
  await expect(page).toHaveURL(new RegExp(`/images/${newest}$`));
  await expect(page.getByRole("status", { name: "Current Result" })).toHaveText(/^\d \/ 3$/);
  await closeViewer(page);
  await expect(pile).toHaveAttribute("aria-expanded", "true");
  await pile.getByRole("button", { name: "Close", exact: true }).click();
  await expect(pile).toHaveAttribute("aria-expanded", "false");
  for (const id of others) await expect(tile(page, id)).toHaveCount(0);
  await pile.click();
  await page.keyboard.press("Escape");
  await expect(tile(page, others[0]!)).toHaveCount(0);
  // An item opens the viewer, which moves among the run's items, and closing it finds them dealt out.
  await pile.click();
  await tile(page, others[0]!).click();
  await expect(page.getByRole("status", { name: "Current Result" })).toHaveText(/^\d \/ 3$/);
  await closeViewer(page);
  await expect(pile).toHaveAttribute("aria-expanded", "true");
  for (const id of others) await expect(tile(page, id)).toBeVisible();
  // Back folds it; phones on iOS keep a single entry.
  if (isPhone(page)) return;
  await page.goBack();
  await expect(pile).toHaveAttribute("aria-expanded", "false");
  await expect(page).toHaveURL(/\/images$/);
});

test("A run whose next page can't be read asks for it once, whatever else arrives @shared", async ({
  page,
  request,
}) => {
  const { results } = await generate(request, { prompt: unique("A failing run"), count: 3 });
  const newest = Math.max(...results);
  const letIn = await listOnly(page, request, results);
  let asked = 0;
  await open(page, "/images");
  await chooseView(page, "Runs");
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has("set")) return route.fallback();
    if (url.searchParams.has("cursor")) {
      asked++;
      return route.fulfill({ status: 404, json: {} });
    }
    url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });
  await tile(page, newest).click();
  await expect.poll(() => asked).toBe(1);
  // Another result redraws the gallery around the run, which is no reason to ask again.
  const [other] = (await generate(request, { prompt: unique("Another bell") })).results;
  await letIn(other!);
  await expect(tile(page, other!)).toBeVisible();
  await page.waitForTimeout(1000);
  expect(asked).toBe(1);
});

test("A run's tile is told by its title and notes, which its menu and Details edit @shared", async ({
  page,
  request,
}) => {
  const made = (await generate(request, { prompt: unique("A run with notes"), count: 2 })).results;
  const newest = Math.max(...made);
  const title = unique("Bells at dusk");
  await listOnly(page, request, made);
  await open(page, "/images");
  await chooseView(page, "Runs");
  await tile(page, newest).click({ button: "right" });
  await pick(page, "Run Title & Notes…");
  const dialog = page.getByRole("dialog", { name: "Run Title & Notes", exact: true });
  await dialog.getByLabel("Title", { exact: true }).fill(title);
  await dialog.getByLabel("Notes", { exact: true }).fill("Two takes for the poster.");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(tile(page, newest)).toContainText(title);
  await expect(tile(page, newest)).toContainText("Two takes for the poster.");
  // Details offers the same dialog, holding what was saved.
  await open(page, `/images/${newest}`);
  await page.getByRole("button", { name: "Run Title & Notes", exact: true }).click();
  await expect(dialog.getByLabel("Notes", { exact: true })).toHaveValue(
    "Two takes for the poster.",
  );
});

test("Upload Files adds each file to Uploads and reports the ones it can't import", async ({
  page,
}) => {
  const name = `${unique("harbour")}.png`;
  // More files than one request may hold; the last lands first in Uploads.
  const more = Array.from({ length: 16 }, () => ({
    name: `${unique("pier")}.png`,
    mimeType: "image/png",
    buffer: solidPng(4, 4),
  }));
  await open(page, "/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await pick(page, "Upload Files…");
  await (
    await chooser
  ).setFiles([
    ...more,
    { name, mimeType: "image/png", buffer: solidPng(4, 4) },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not media") },
  ]);
  await expect(page.getByText(/^notes\.txt: /)).toBeVisible();
  await expect(viewButton(page)).toHaveAccessibleName(/^Uploads( \d+)?$/);
  await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
});

test("Imported and Uploads show external items without generations @shared", async ({
  page,
  request,
}) => {
  const name = `${unique("uploaded")}.png`;
  const shared = `${unique("shared")}.png`;
  const [generated] = (await generate(request, { prompt: unique("A generated gate") })).results;
  const uploaded = await upload(request, name, randomColour());
  const share = await request.post("/share", {
    maxRedirects: 0,
    multipart: {
      file: { buffer: solidPng(4, 4), mimeType: "image/png", name: shared },
    },
  });
  expect(share.status()).toBe(303);
  const sharedId = Number(
    new URL(share.headers().location!, "http://studio").searchParams.get("shared"),
  );
  await listOnly(page, request, [generated!, uploaded, sharedId]);
  await open(page, "/images");
  await expect(tile(page, generated!)).toBeVisible();
  await expect(tile(page, uploaded)).toBeHidden();
  await chooseView(page, "Imported");
  await expect(tile(page, uploaded)).toBeVisible();
  await expect(tile(page, sharedId)).toBeVisible();
  await expect(tile(page, generated!)).toBeHidden();
  await chooseView(page, "Uploads");
  await expect(tile(page, uploaded)).toBeVisible();
  await expect(tile(page, sharedId)).toBeVisible();
  await expect(tile(page, generated!)).toBeHidden();
});

test("Imported audio lists under Videos' Imported view and plays in the viewer @shared", async ({
  page,
  request,
}) => {
  // A tenth of a second of 8-bit mono silence as a WAV file.
  const wav = Buffer.alloc(844, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(836, 4);
  wav.write("WAVEfmt ", 8);
  [16, 0x10001, 8000, 8000, 0x80001].forEach((v, i) => wav.writeUInt32LE(v, 16 + i * 4));
  wav.write("data", 36);
  wav.writeUInt32LE(800, 40);
  const response = await request.post("/api/media/import", {
    multipart: { file: { buffer: wav, mimeType: "audio/wav", name: `${unique("A tone")}.wav` } },
  });
  const [row] = (await response.json()) as { media: { id: number } }[];
  const id = row!.media.id;
  await open(page, "/videos?output=audio");
  await chooseView(page, "Imported", "Videos");
  await expect(viewButton(page, "Videos")).toContainText("Imported · Audio");
  await tile(page, id).click();
  await expect(page).toHaveURL(new RegExp(`/videos/${id}$`));
  await expect(page.locator(`video[src$="/api/media/${id}/file"]`)).toBeAttached();
  await expect(action(page, "Like")).toBeVisible();
  // It has no text to run again, so Recreate's rows are greyed.
  await expect(action(page, "Animate")).toHaveCount(0);
  await action(page, "Recreate").click();
  // A desktop row's name ends with its key.
  await expect(page.getByRole("menuitem", { name: /^Run Again ?R?$/ })).toBeDisabled();
});

test("Failed and waiting work stay out of the gallery @shared", async ({ page, request }) => {
  const prompt = unique("A hidden kettle");
  const [done] = (await generate(request, { prompt })).results;
  await listOnly(page, request, [done!]);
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

test("An empty gallery names Radiance's gap, with no button @shared", async ({ page }) => {
  // Held back, the event stream can't bring other specs' results.
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/media?**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/gallery/timeline?**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/jobs?**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/models", (route) => route.fulfill({ json: { data: [] } }));
  await open(page, "/images");
  // Videos mounts beside Images once the browser is idle, as empty and with the same words.
  const images = page.getByRole("region", { name: "Images", exact: true });
  await expect(images.getByText(/Radiance has no models/)).toBeVisible();
  await expect(images.getByRole("link", { name: "Open Files", exact: true })).toHaveCount(0);
});

test("Chat About These hands Chat every selected item @shared", async ({ page, request }) => {
  const prompt = unique("A selected heron");
  const ids = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const id of ids) await tile(page, id!).click();
  await expect(selectionBar(page)).toContainText("2 Selected");
  await tile(page, ids[0]!).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Chat About These", exact: true }).click();
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveAttribute(
    "placeholder",
    "What should change in these?",
  );
  await expect(page.getByText("2 Items", { exact: true })).toBeVisible();
});
