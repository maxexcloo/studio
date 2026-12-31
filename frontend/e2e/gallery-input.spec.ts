import { expect, generate, isPhone, open, randomColour, test, unique, upload } from "./fixtures";
import {
  chooseView,
  closeFilters,
  closeViewer,
  openFilters,
  openResults,
  pick,
  pickFilter,
  searchFor,
  searchGallery,
  searchMedia,
  selectionBar,
  shown,
  tab,
  tile,
  viewerReady,
} from "./helpers";

test("Delete on a selection deletes it after asking @shared", async ({ page, request }) => {
  const prompt = unique("A deleted dune");
  const [media] = (await generate(request, { prompt })).results;
  await openResults(page, prompt);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, media!).click();
  await page.keyboard.press("Delete");
  await page
    .getByRole("dialog", { name: "Delete Item", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(tile(page, media!)).toBeHidden();
});

test("A tile tap opens the viewer without waiting for a second tap @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A tapped reef");
  const [media] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  // Timers stop here, so a tap that waited for a second tap would never open the viewer.
  await page.clock.install();
  await tile(page, media!).click();
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
});

test("A double tap on a phone's tile likes it, and a single one opens it", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "A desktop's click opens at once");
  const prompt = unique("A twice tapped reef");
  const [media] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  // Both clicks in one go, as a slow runner could spread two taps past the wait.
  const twice = () =>
    tile(page, media!).evaluate((el) => {
      for (const detail of [1, 2])
        el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
    });
  await twice();
  const like = tile(page, media!).getByRole("button", { name: "Undo Like", exact: true });
  await expect(like).toBeVisible();
  await expect(page).toHaveURL(/\/images(\?|$)/);
  await twice();
  await expect(like).toHaveCount(0);
  await tile(page, media!).tap();
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
});

test("Back after closing the viewer leaves the page it opened over @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A closed cove");
  const [media] = (await generate(request, { prompt })).results;
  await open(page, "/videos");
  await tab(page, "Images").click();
  await searchFor(page, prompt, 1);
  await tile(page, media!).click();
  await viewerReady(page);
  await closeViewer(page);
  await page.goBack();
  await expect(page).toHaveURL(/\/videos$/);
});

test("A single-choice menu closes on pick @shared", async ({ page, request }) => {
  await generate(request, { prompt: unique("A quiet pond") });
  await open(page, "/images");
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  // Its label says it all, so it has no line beneath.
  await expect(page.getByRole("menuitemradio", { name: "Liked First", exact: true })).toHaveText(
    "Liked First",
  );
  await pick(page, "Oldest First");
  await expect(page.getByRole("menu")).toBeHidden();
});

test("The gallery scrolls to follow the viewer, so closing lands on the item @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A followed ridge");
  // A request makes at most four images.
  const jobs = await Promise.all(
    Array.from({ length: 8 }, () => generate(request, { prompt, count: 4 })),
  );
  const ids = jobs.flatMap((j) => j.results.map(String));
  await open(page, "/images");
  // Wait for the debounced search response itself: our freshly generated items may already lead the unfiltered list.
  await searchMedia(page, prompt);
  const first = page.locator(`a[data-id]${shown}`).first();
  await expect
    .poll(async () => ids.includes((await first.getAttribute("data-id")) ?? ""))
    .toBe(true);
  await first.click();
  await viewerReady(page);
  for (let i = 0; i < 28; i++) {
    const url = page.url();
    await expect(async () => {
      if (page.url() === url) await page.keyboard.press("ArrowRight");
      expect(page.url()).not.toBe(url);
    }).toPass();
  }
  const id = Number(new URL(page.url()).pathname.split("/").at(-1));
  await closeViewer(page);
  await expect(tile(page, id)).toBeInViewport();
});

test("Filters list the gallery's own values with counts, each time they open", async ({
  page,
  request,
}) => {
  const dune = unique("Dune");
  for (const name of ["film-grain", "ink-wash"])
    await generate(request, { prompt: dune, loras: [{ name, strength: 0.8 }] });
  await open(page, "/images");
  const search = await searchFor(page, dune, 2);
  if (isPhone(page)) await search.press("Enter");
  // Named by ID until Studio next refreshes the Library's names, which another spec's save does.
  for (let opening = 0; opening < 2; opening++) {
    const filters = await openFilters(page);
    await expect(
      filters.getByRole("group", { name: "LoRA", exact: true }).getByRole("button"),
    ).toHaveText([/^film[- ]grain\s*1$/i, /^ink[- ]wash\s*1$/i]);
    await closeFilters(filters);
  }
});

test("A search with nothing to show says so in one line, and clearing it shows the gallery @shared", async ({
  page,
  request,
}) => {
  const [id] = (await generate(request, { prompt: unique("A found key") })).results;
  await open(page, "/images");
  const field = await searchGallery(page, unique("Nothing like this"));
  const line = page.getByText("No Matches", { exact: true });
  await expect(line).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear Search", exact: true })).toHaveCount(0);
  await field.fill("");
  await expect(line).toHaveCount(0);
  await expect(tile(page, id!)).toBeVisible();
});

test("A filter with nothing to show says so, and Filters' Use Default shows the item again", async ({
  page,
  request,
}) => {
  const prompt = unique("A kept key");
  const [id] = (await generate(request, { prompt })).results;
  const [disliked] = (await generate(request, { prompt: unique("A hidden key") })).results;
  await request.put(`/api/media/${disliked}/verdict`, { data: { verdict: "hide" } });
  await open(page, "/images");
  const filters = await openFilters(page);
  await pickFilter(filters, "Rating", "Disliked");
  await closeFilters(filters);
  // Enter gives a phone its toolbar back.
  await (await searchMedia(page, prompt)).press("Enter");
  await expect(page.getByText("No Matches", { exact: true })).toBeVisible();
  const again = await openFilters(page);
  await again.getByRole("button", { name: "Use Default", exact: true }).click();
  await closeFilters(again);
  await expect(tile(page, id!)).toBeVisible();
});

test("A selection becomes a new collection the View menu opens", async ({ page, request }) => {
  const leaf = unique("A leaf");
  const [kept] = (await generate(request, { prompt: `${leaf}, collected` })).results;
  const [left] = (await generate(request, { prompt: `${leaf}, loose` })).results;
  const name = unique("Leaves");
  await openResults(page, leaf, 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, kept!).click();
  const bar = selectionBar(page);
  await bar.getByRole("button", { name: "More", exact: true }).click();
  const sub = page.getByRole("menuitem", { name: "New Collection…", exact: true });
  await expect(async () => {
    if (!(await sub.isVisible())) await pick(page, "Add to Collection");
    await expect(sub).toBeVisible({ timeout: 1_000 });
  }).toPass();
  // A mouse moving into the submenu reads to Kobalte as leaving the menu, so phones tap.
  await (isPhone(page) ? sub.tap() : sub.click());
  const dialog = page.getByRole("dialog", { name: "New Collection", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeHidden();

  await chooseView(page, name);
  await expect(tile(page, kept!)).toBeVisible();
  await expect(tile(page, left!)).toBeHidden();
  await chooseView(page, "All");
  // Found by name, as other specs' newer results can push it past the rows in view.
  await searchFor(page, leaf, 2);
  await expect(tile(page, left!)).toBeVisible();
});

test("Uploads show in their view as they arrive @shared", async ({ page, request }) => {
  const first = await upload(request, `${unique("A first kite")}.png`, randomColour());
  await open(page, "/images");
  await chooseView(page, "Uploads");
  await expect(tile(page, first)).toBeVisible();
  const second = await upload(request, `${unique("A second kite")}.png`, randomColour());
  await expect(tile(page, second)).toBeVisible();
  const third = await upload(request, `${unique("A third kite")}.png`, randomColour());
  await expect(tile(page, third)).toBeVisible();
  await expect(page.getByText("Couldn't load the gallery.")).toHaveCount(0);
});

test("An upload that lands while a search refreshes shows once it has @shared", async ({
  page,
  request,
}) => {
  const kite = unique("A landing kite");
  const first = await upload(request, `${kite}.png`, randomColour());
  await open(page, "/images");
  await chooseView(page, "Uploads");
  // Only Studio can say what a search finds, so each upload has the list read again.
  await searchFor(page, kite, 1);
  await expect(tile(page, first)).toBeVisible();
  // The next refresh is answered before the third upload exists, and its answer held.
  const answered = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  let refreshes = 0;
  await page.route(
    (url) => url.pathname === "/api/media" && url.searchParams.get("q") === kite,
    async (route) => {
      if (refreshes++) return route.continue();
      const response = await route.fetch();
      answered.resolve();
      await held.promise;
      await route.fulfill({ response });
    },
  );
  const counted = () =>
    page.waitForResponse(
      (r) =>
        r.url().includes("/api/gallery/timeline?") &&
        new URL(r.url()).searchParams.get("q") === kite,
    );
  const secondHeard = counted();
  const second = await upload(request, `${kite} two.png`, randomColour());
  await Promise.all([answered.promise, secondHeard]);
  // The page has heard of the third once it reads the dates again, with the refresh still held.
  const thirdHeard = counted();
  const third = await upload(request, `${kite} three.png`, randomColour());
  await thirdHeard;
  expect(refreshes).toBe(1);
  await expect(tile(page, second)).toBeHidden();
  held.resolve();
  await expect(tile(page, second)).toBeVisible();
  await expect(tile(page, third)).toBeVisible();
  await expect(page.getByText("Couldn't load the gallery.")).toHaveCount(0);
});

test("Switching the view while the list loads shows the new list @shared", async ({
  page,
  request,
}) => {
  const uploaded = await upload(request, `${unique("A switched kite")}.png`, randomColour());
  // Every list answers late, so the view changes while the whole gallery's first page loads.
  await page.route("**/api/media?*", async (route) => {
    await new Promise((later) => setTimeout(later, 1500));
    await route.continue();
  });
  await open(page, "/images");
  await chooseView(page, "Uploads");
  await expect(tile(page, uploaded)).toBeVisible();
  await expect(page.getByText("Couldn't load the gallery.")).toHaveCount(0);
});

test("Choosing a filter value leaves the others to pick beside it @shared", async ({
  page,
  request,
}) => {
  // Notes find them, as a caption may retitle an upload.
  const kite = unique("A facet kite");
  const tall = await upload(request, "tall.png", [40, 160, 90]);
  const square = await upload(request, "square.png", [160, 40, 90], [512, 512]);
  for (const id of [tall, square])
    expect((await request.patch(`/api/media/${id}`, { data: { notes: kite } })).ok()).toBe(true);
  await open(page, "/images");
  await chooseView(page, "Uploads");
  await searchFor(page, kite, 2);
  const filters = await openFilters(page);
  const aspects = filters.getByRole("group", { name: "Aspect Ratio", exact: true });
  const squares = aspects.getByRole("button", { name: /^square/i });
  const portraits = aspects.getByRole("button", { name: /^portrait/i });
  await squares.click();
  await expect(tile(page, tall)).toBeHidden();
  await portraits.click();
  await closeFilters(filters);
  for (const id of [tall, square]) await expect(tile(page, id)).toBeVisible();
});

test("A gallery that failed to load tries again by itself once the browser is back online @shared", async ({
  page,
  context,
}) => {
  let failing = true;
  await page.route("**/api/media?*", (route) =>
    failing ? route.fulfill({ status: 500, json: {} }) : route.fallback(),
  );
  await open(page, "/images");
  const failed = page.getByText("Couldn't load the gallery.");
  await expect(failed).toBeVisible({ timeout: 15_000 });
  failing = false;
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(failed).toHaveCount(0);
});

test("On a slow link, no other gallery's list is read, and a tap opens the viewer at once @shared", async ({
  page,
  request,
}) => {
  await generate(request, { prompt: unique("A slow lagoon") });
  // Every picture and file takes 3 s, as on a slow phone link.
  await page.route(/\/api\/media\/\d+\/(thumb|file)/, async (route) => {
    await new Promise((done) => setTimeout(done, 3000));
    await route.fallback().catch(() => {});
  });
  let pictured = 0;
  const others: string[] = [];
  page.on("requestfinished", (r) => {
    if (!pictured && /\/api\/media\/\d+\/thumb/.test(r.url())) pictured = Date.now();
  });
  page.on("request", (r) => {
    if (/\/api\/media\?(.*&)?kind=(video|audio)/.test(r.url())) others.push(r.url());
  });
  await open(page, `/images`);
  // The newest, as other specs' results can push this one's out of view meanwhile.
  const newest = page.locator(`a[data-id]${shown}`).first();
  await expect(newest.locator("img")).toBeVisible();
  await expect.poll(() => pictured, { timeout: 10_000 }).toBeGreaterThan(0);
  const media = Number(await newest.getAttribute("data-id"));
  await tile(page, media).click();
  // The viewer shows while its file is still on its way.
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`), { timeout: 2000 });
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 2000 });
  // Another gallery's list waits until its tab is reached for.
  expect(others).toEqual([]);
});

test("A collection is ticked for what it holds, and a second press takes it out @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A ticked gannet");
  const name = unique("Gannets");
  const [media] = (await generate(request, { prompt })).results;
  await request.post("/api/gallery/collections", { data: { name, mediaIds: [media!] } });
  await openResults(page, prompt);
  await tile(page, media!).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to Collection", exact: true }).click();
  const row = page.getByRole("menuitemcheckbox", { name, exact: true });
  await expect(row).toHaveAttribute("aria-checked", "true");
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText(`Removed from ${name}`)).toBeVisible();
  await row.click();
  await expect(row).toHaveAttribute("aria-checked", "true");
});

test("A dropped file that can't be read says so @shared", async ({ page }) => {
  await open(page, "/images");
  const seen = page.locator(`a[data-id]${shown}`).first();
  await expect(seen).toBeVisible();
  await seen.evaluate((el) => {
    // As a file moved since it was picked up answers.
    const gone = {
      isFile: true,
      file: (_: unknown, refuse: (e: Error) => void) => refuse(new Error("The file has moved")),
    };
    DataTransferItem.prototype.webkitGetAsEntry = () => gone as unknown as FileSystemEntry;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["x"], "gone.png", { type: "image/png" }));
    el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  });
  await expect(page.getByText("The file has moved", { exact: true })).toBeVisible();
});
