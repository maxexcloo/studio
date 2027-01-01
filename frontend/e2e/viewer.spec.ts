import { expect, generate, holdFirst, isPhone, open, test, unique } from "./fixtures";
import {
  action,
  closeViewer,
  drag,
  matching,
  openResults,
  pick,
  searchFor,
  searchGallery,
  shown,
  swipe,
  tile,
  viewNew,
  viewerAction,
  viewerReady,
} from "./helpers";

/** The viewer's time, such as "13:04" today or "13:04, Yesterday" if a run crosses midnight. */
const madeAt = /^\d{2}:\d{2}(, Yesterday)?$/;

test("Report records its reasons and fixes the image as a new version @shared", async ({
  page,
  request,
}) => {
  const { media, prompt } = await viewNew(page, request);
  await viewerAction(page, "Report…");
  const dialog = page.getByRole("dialog", { name: "Report", exact: true });
  for (const reason of ["Hands", "Face"])
    await dialog.getByRole("button", { name: reason, exact: true }).click();
  await dialog.getByRole("button", { name: "Fix & Run Again", exact: true }).click();
  await expect(dialog).toBeHidden();
  const read = async () => (await (await request.get(`/api/media/${media}`)).json()).issue;
  await expect.poll(read).toBe("Face, Hands");
  const versions = async () =>
    (
      (await (await request.get(`/api/media/${media}/versions`)).json()) as { prompt: string }[]
    ).map((each) => each.prompt);
  await expect
    .poll(versions)
    .toContain(`${prompt}, a natural, well-formed face, natural hands with five fingers`);
});

test("Inspect Image answering late isn't taken for the next item reported @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("An inspected pier");
  const [first, second] = (await generate(request, { prompt, count: 2 })).results;
  await openResults(page, prompt, 2);
  const dialog = page.getByRole("dialog", { name: "Report", exact: true });
  const report = async (id: number) => {
    await tile(page, id).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Report…", exact: true }).click();
    await expect(dialog).toBeVisible();
  };
  await report(first!);
  const inspect = await holdFirst(page, (url) => url.pathname === "/api/assistant/inspect", {
    issue: "Hands",
    reason: "",
  });
  await dialog.getByRole("button", { name: "Inspect Image", exact: true }).click();
  await inspect.asked;
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await report(second!);
  await inspect.answer();
  await expect(dialog.getByRole("button", { name: "Report Only", exact: true })).toBeDisabled();
});

test("A like comes off as Report opens, and returns on Cancel @shared", async ({
  page,
  request,
}) => {
  const { media } = await viewNew(page, request);
  await request.put(`/api/media/${media}/verdict`, { data: { verdict: "star" } });
  await expect(action(page, "Undo Like")).toBeVisible();
  const verdict = async () => (await (await request.get(`/api/media/${media}`)).json()).verdict;
  const dialog = page.getByRole("dialog", { name: "Report", exact: true });
  await viewerAction(page, "Report…");
  await expect.poll(verdict).toBe("neutral");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.poll(verdict).toBe("star");
});

test("R runs the shown image again and P recreates it in the composer @shared", async ({
  page,
  request,
}) => {
  const { prompt } = await viewNew(page, request);
  const runs = async () =>
    (await (await request.get(`/api/media?${new URLSearchParams({ q: prompt })}`)).json()).items
      .length;
  expect(await runs()).toBe(1);
  await page.keyboard.press("r");
  await expect.poll(runs).toBe(2);
  await page.keyboard.press("p");
  const composer = page.getByRole("dialog", { name: "Composer", exact: true });
  await expect(composer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(prompt);
});

test("Escape closes the viewer and returns to its tile @shared", async ({ page, request }) => {
  const { media } = await viewNew(page, request);
  // The details panel, when shown, closes first.
  await closeViewer(page);
  await expect(tile(page, media)).toBeFocused();
});

test("An image that fails to load says so, and Try Again loads it @shared", async ({
  page,
  request,
}) => {
  const display = /\/api\/media\/\d+\/file\?size=display/;
  await page.route(display, (route) => route.abort());
  await viewNew(page, request);
  await expect(page.getByText("Couldn't load the image.", { exact: true })).toBeVisible();
  const retry = page.getByRole("button", { name: "Try Again", exact: true });
  await page.unroute(display);
  await retry.click();
  await expect(retry).toBeHidden();
});

test("Copy copies the prompt and the details @shared", async ({ context, page, request }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { prompt } = await viewNew(page, request);
  const copy = async (name: string) => {
    await viewerAction(page, "Copy");
    await pick(page, name);
    return page.evaluate(() => navigator.clipboard.readText());
  };
  await expect.poll(() => copy("Prompt")).toBe(prompt);
  const copied = await copy("Details");
  // Every value Details shows, as labelled lines.
  expect(copied).toContain(`Prompt: ${prompt}`);
  expect(copied).toMatch(/^Model: \S/m);
  expect(copied).toMatch(/^Dimensions: \d+ × \d+$/m);
  // From the item's own read, which the gallery's copy lacks.
  expect(copied).toMatch(/^File Size: \S/m);
  expect(copied).toMatch(/^Total: \S/m);
});

test("Chat About This starts a chat draft that names the image", async ({ page, request }) => {
  await viewNew(page, request);
  await viewerAction(page, "Chat About This");
  await expect(page).toHaveURL(/\/chat\/new$/);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveAttribute(
    "placeholder",
    "What would make this better?",
  );
});

test("The viewer's More menu lists Similar as a row of its own, and Recreate holds More Like This", async ({
  page,
  request,
}) => {
  await viewNew(page, request);
  await viewerAction(page, "More");
  await expect(page.getByRole("menuitem", { name: "Similar", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "More Like This", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await viewerAction(page, "Recreate");
  await expect(page.getByRole("menuitem", { name: "More Like This", exact: true })).toBeVisible();
});

test("A model picked in Edit stays for the session, never as the saved default", async ({
  page,
  request,
  browserName,
}) => {
  // The composer behind the viewer has an Edit of its own, so the bar's is found by its menu.
  const edit = page.locator('[data-menu="edit"]');
  const model = page.getByRole("menuitemradio", { name: "Fixture Inpaint", exact: true });
  const useDefault = page.getByRole("menuitem", { name: /^Use Default/ });
  const saved: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET" && r.url().endsWith("/api/preferences"))
      saved.push(r.postData() ?? "");
  });
  const prompt = unique("A kept jetty");
  await generate(request, { prompt, count: 2 });
  const [first, second] = await matching(request, prompt);
  await open(page, "/images");
  await searchFor(page, prompt, 2);
  await tile(page, first!).click();
  await viewerReady(page);
  await edit.click();
  await pick(page, "Model");
  // A mouse moving into the submenu reads to Kobalte as leaving the menu, so phones tap.
  await (isPhone(page) ? model.tap() : model.click());
  await expect(model).toBeChecked();
  const close = () =>
    expect(async () => {
      if (await page.getByRole("menu").count()) await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    }).toPass();
  // Closing the menu steps history back, so the next item opens in the viewer rather than by a new load.
  await close();
  // Chromium phones swipe through touch input; elsewhere the arrow keys move.
  const next = () =>
    isPhone(page) && browserName === "chromium"
      ? swipe(page, true, page.viewportSize()!.height / 2)
      : page.keyboard.press("ArrowRight");
  await expect(async () => {
    if (!page.url().endsWith(`/images/${second}`)) await next();
    await expect(page).toHaveURL(new RegExp(`/images/${second}$`), { timeout: 1000 });
  }).toPass();
  await edit.click();
  await pick(page, "Model");
  // The model it runs on is ticked where it is listed, with no row repeating it.
  await expect(page.getByRole("menuitemradio", { checked: true })).toHaveCount(1);
  await expect(model).toBeChecked();
  await expect(useDefault).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: /^(Automatic|Default)/ })).toHaveCount(0);
  // Nothing was saved, so a new load starts on the default again.
  await close();
  expect(saved.filter((body) => body.includes("editModel"))).toEqual([]);
  await page.reload();
  await viewerReady(page);
  await edit.click();
  await pick(page, "Model");
  await expect(page.getByRole("menuitemradio", { checked: true })).toHaveCount(1);
  await expect(model).not.toBeChecked();
  await expect(useDefault).toHaveCount(0);
});

test("The viewer counts every matching item, not only those loaded @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A counted reed");
  await generate(request, { prompt, count: 3 });
  const [first] = await matching(request, prompt);
  // One page of two that fails to continue, so the gallery has loaded fewer items than match.
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("cursor")) return route.fulfill({ status: 404, json: {} });
    if (!url.searchParams.has("ids")) url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });
  await open(page, "/images");
  await searchGallery(page, prompt);
  await expect(page.locator(`a[data-id]${shown}`)).toHaveCount(2);
  await tile(page, first!).click();
  await expect(page.getByRole("status", { name: "Current Result", exact: true })).toHaveText(
    "1 / 3",
  );
  // The time made sits under the count, apart from its status.
  await expect(page.locator("header[data-chrome]").getByText(madeAt)).toBeVisible();
});

test("Opening the viewer asks once for a page that can't be read @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A failing reed");
  await generate(request, { prompt, count: 3 });
  const [first] = await matching(request, prompt);
  // Held back, as another spec's new result has a searched list read again, and then its next page.
  await page.route(/\/api\/events/, () => {});
  let asked = 0;
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("cursor")) {
      if (url.searchParams.get("q") === prompt) asked++;
      return route.fulfill({ status: 404, json: {} });
    }
    if (!url.searchParams.has("ids")) url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });
  await open(page, "/images");
  await searchGallery(page, prompt);
  await expect(page.locator(`a[data-id]${shown}`)).toHaveCount(2);
  // The search's own page, as the whole gallery's fails before it.
  await expect.poll(() => asked).toBe(1);
  await expect(page.getByText("Couldn't load more.")).toBeVisible();
  // A list that failed is read again as the viewer opens on it, and its next page once after that,
  // though the gallery beneath and the viewer both want it.
  asked = 0;
  await tile(page, first!).click();
  await viewerReady(page);
  await expect.poll(() => asked).toBe(1);
  await page.waitForTimeout(1000);
  expect(asked).toBe(1);
});

test("A lone item keeps its time without a count, and its header follows its title @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A lone reed");
  await generate(request, { prompt });
  const [only] = await matching(request, prompt);
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  await tile(page, only!).click();
  await viewerReady(page);
  const header = page.locator("header[data-chrome]");
  await expect(header.getByText(madeAt)).toBeVisible();
  await expect(header.getByRole("status", { name: "Current Result", exact: true })).toHaveCount(0);
  const heading = header.locator("p").first();
  const line = (at: number) => heading.locator("> span").nth(at);
  await expect(line(0)).toHaveText(/^Lone Reed/);
  await expect(line(1)).toHaveText(/^Fixture .* · \d+ × \d+$/);
  await expect(heading).not.toContainText(/\d{2}:\d{2}/);
  // Without a title, the model leads and isn't named again.
  const untitled = await request.patch(`/api/media/${only}`, { data: { title: "" } });
  expect(untitled.ok()).toBe(true);
  await expect(line(0)).toHaveText(/^Fixture /);
  await expect(line(1)).toHaveText(/^\d+ × \d+$/);
});

test("Arrow keys carry the viewer past the loaded pages @shared", async ({ page, request }) => {
  const prompt = unique("A paged reed");
  await generate(request, { prompt, count: 5 });
  const ids = await matching(request, prompt);
  expect(ids).toHaveLength(5);
  // Pages of two, and the gallery gets only the first, so the viewer pages in the rest.
  let paging = false;
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("cursor") && !paging) return route.fulfill({ status: 404, json: {} });
    if (!url.searchParams.has("ids")) url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });
  await open(page, "/images");
  await searchGallery(page, prompt);
  await expect(page.locator(`a[data-id]${shown}`)).toHaveCount(2);
  paging = true;
  await tile(page, ids[0]!).click();
  await viewerReady(page);
  for (const id of ids.slice(1)) {
    const at = new RegExp(`/images/${id}$`);
    // A step past the loaded end waits for the next page.
    await expect(async () => {
      if (!at.test(page.url())) await page.keyboard.press("ArrowRight");
      await expect(page).toHaveURL(at, { timeout: 1000 });
    }).toPass();
  }
});

test("Title & Notes sits in Details, and the title heads them after saving @shared", async ({
  page,
  request,
}) => {
  await viewNew(page, request);
  const title = unique("A named jetty");
  // Desktop opens with Details beside the media.
  const details = page.getByRole("complementary", { name: "Details", exact: true });
  await details.getByRole("button", { name: "Title & Notes", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Title & Notes", exact: true });
  await dialog.getByRole("textbox", { name: "Title", exact: true }).fill(title);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(details.getByText(title, { exact: true })).toBeVisible();
});

test("Compare keeps both sides in view as one is picked, and Z shows it alone @shared", async ({
  page,
  request,
}) => {
  const { results } = await generate(request, { prompt: unique("A compared quay"), count: 2 });
  const made = await request.post("/api/plugins/compare/comparisons", {
    data: { title: unique("Quay"), mediaIds: results },
  });
  expect(made.ok()).toBe(true);
  await open(page, `/images/${results[0]}`);
  await viewerReady(page);
  await action(page, "Thumbnails").click();
  await page.getByRole("button", { name: /^Show: / }).click();
  await pick(page, "Compare");
  const sides = page.getByRole("button", { name: /^Pick / });
  await expect(sides).toHaveCount(2);
  await sides.nth(1).click();
  await expect(page).toHaveURL(new RegExp(`/images/${results[1]}$`));
  await expect(sides).toHaveCount(2);
  // The actions follow the picked side.
  await action(page, "Like").click();
  const verdict = async () =>
    (await (await request.get(`/api/media/${results[1]}`)).json()).verdict;
  await expect.poll(verdict).toBe("star");
  await page.keyboard.press("z");
  await expect(sides).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/images/${results[1]}$`));
});

test("The thumbnail strip opens from its handle, and a thumbnail opens its item", async ({
  page,
  request,
}) => {
  const { results } = await generate(request, { prompt: unique("A stripped quay"), count: 2 });
  await open(page, `/images/${results[0]}`);
  await viewerReady(page);
  const show = page.getByRole("button", { name: /^Show: / });
  // Hidden until its handle shows it.
  await expect(show).toHaveCount(0);
  await action(page, "Thumbnails").click();
  await show.click();
  await pick(page, "Run");
  await expect(show).toHaveAccessibleName("Show: Run");
  const thumbs = page.locator("[data-strip] a");
  await expect(thumbs).toHaveCount(2);
  await thumbs.and(page.locator(":not([aria-current])")).click();
  await expect(page).toHaveURL(new RegExp(`/images/${results[1]}$`));
});

test("A drag down closes the viewer", async ({ page, request }) => {
  test.skip(!isPhone(page), "Desktop closes with Escape");
  await viewNew(page, request);
  const { width, height } = page.viewportSize()!;
  await drag(page, [width / 2, height / 2], 0, 300);
  await expect(page).toHaveURL(/\/images$/);
});

test("Dragging the Details sheet's handle down closes it", async ({ page, request }) => {
  test.skip(!isPhone(page), "Desktop shows Details as a panel");
  await viewNew(page, request);
  await action(page, "Details").click();
  const sheet = page.getByRole("dialog", { name: "Details", exact: true });
  await expect(sheet).toBeVisible();
  // A grab while it slides in would hold it there, so press once it has arrived.
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const box = (await sheet.getByRole("heading", { name: "Details" }).boundingBox())!;
  const y = box.y + box.height / 2;
  // Most of the way down, which closes it whatever the release speed.
  await drag(page, [box.x + box.width / 2, y], 0, page.viewportSize()!.height - 10 - y);
  await expect(sheet).toBeHidden();
});

test("Full Screen hides the bars and takes the browser full screen, and any way out leaves both @shared", async ({
  page,
  request,
}) => {
  await viewNew(page, request);
  const viewer = page.locator(".pswp");
  const full = () => page.evaluate(() => !!document.fullscreenElement);
  await action(page, "Full Screen").click();
  await expect(viewer).not.toHaveClass(/pswp--ui-visible/);
  await expect.poll(full).toBe(true);
  // Escape leaves it before it closes anything.
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveClass(/pswp--ui-visible/);
  await expect.poll(full).toBe(false);
  // C goes in again, and the browser's own exit brings the bars back.
  await page.keyboard.press("c");
  await expect.poll(full).toBe(true);
  await page.evaluate(() => document.exitFullscreen());
  await expect(viewer).toHaveClass(/pswp--ui-visible/);
  await expect(action(page, "Recreate")).toBeVisible();
});

test("Edit's Paint Mask… opens over the viewer; Cancel returns to the item and Use goes on to the composer", async ({
  page,
  request,
}) => {
  await viewNew(page, request);
  const viewer = page.url();
  const editor = page.getByRole("dialog", { name: "Mask", exact: true });
  const composer = page.getByRole("dialog", { name: "Composer", exact: true });
  const paint = async () => {
    await viewerAction(page, "Edit");
    await pick(page, "Paint Mask…");
    await expect(editor.getByRole("button", { name: "Select Subject", exact: true })).toBeVisible();
    await expect(page.locator(".pswp")).toBeAttached();
    expect(page.url()).toBe(viewer);
  };
  await paint();
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(composer).toBeHidden();
  await paint();
  const canvas = editor.locator("canvas");
  // Its own size, rather than a canvas's 300 × 150, once the picture has loaded.
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => c.height)).not.toBe(150);
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 20, { steps: 3 });
  await page.mouse.up();
  await editor.getByRole("button", { name: "Use", exact: true }).click();
  await expect(composer.getByRole("button", { name: "Edit Mask", exact: true })).toBeVisible();
  await expect(composer.getByRole("button", { name: /^References/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(composer).toBeHidden();
  await expect(page.locator(".pswp")).toBeAttached();
  expect(page.url()).toBe(viewer);
});

test("Edit in Composer opens over the viewer, and Escape, Back and Generate return to the item", async ({
  page,
  request,
  browserName,
}) => {
  await viewNew(page, request);
  const viewer = page.url();
  const composer = page.getByRole("dialog", { name: "Composer", exact: true });
  const edit = async () => {
    await viewerAction(page, "Edit");
    await pick(page, "Edit in Composer");
    await expect(composer).toBeVisible();
  };
  const back = async () => {
    await expect(composer).toBeHidden();
    await expect(page.locator(".pswp")).toBeAttached();
    expect(page.url()).toBe(viewer);
  };
  await edit();
  await page.keyboard.press("Escape");
  await back();
  // An iPhone keeps no history of its own to step back through.
  if (!(isPhone(page) && browserName === "webkit")) {
    await edit();
    await page.goBack();
    await back();
  }
  await edit();
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).fill("at night");
  if (isPhone(page)) await composer.getByRole("button", { name: "Done", exact: true }).click();
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/jobs"));
  await composer.getByRole("button", { name: "Edit Image", exact: true }).click();
  expect((await sent).postDataJSON().request.prompt).toBe("at night");
  await back();
});

test("Stepping to the next item finds its details read, once the viewer has rested @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A row of beach huts");
  const { results } = await generate(request, { prompt, count: 3 });
  const [, middle, next] = results.toSorted((a, b) => b - a);
  const paths = [`/api/media/${next}`, `/api/media/${next}/versions`];
  await openResults(page, prompt, 3);
  const read = Promise.all(
    paths.map((path) => page.waitForResponse((r) => new URL(r.url()).pathname === path)),
  );
  await tile(page, middle!).click();
  await viewerReady(page);
  for (const response of await read) await response.finished();
  // Anything it still had to ask for would never come.
  await page.route(
    (url) => paths.includes(url.pathname),
    () => {},
  );
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(new RegExp(`/images/${next}$`));
  const details = page.getByRole("complementary", { name: "Details", exact: true });
  await expect(details.getByText("Origin", { exact: true }).first()).toBeVisible();
  await expect(details.getByText("File Size", { exact: true })).toBeVisible();
});
