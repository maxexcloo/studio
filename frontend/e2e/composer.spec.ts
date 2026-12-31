import type { Locator, Page, Route } from "@playwright/test";

import { expect, isPhone, open, test, unique } from "./fixtures";
import { closeFilters, onePage, pickFilter, shown, tab } from "./helpers";

/** Opens the composer and returns its prompt: on phones the drawer's, which a lazy chunk delivers after the page loads. */
async function openComposer(page: Page) {
  await open(page, "/create");
  const sheet = page.getByRole("dialog", { name: "Composer", exact: true });
  if (isPhone(page)) await expect(sheet).toBeVisible();
  return (isPhone(page) ? sheet : page).getByRole("textbox", { name: "Prompt", exact: true });
}

test("The reference picker numbers a pick @shared", async ({ page }) => {
  await open(page, "/create");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const pictures = page.getByRole("group", { name: "Pictures", exact: true });
  await pictures.locator("button[aria-pressed=false]").first().click();
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(1);
});

test("The reference picker keeps its search, sort and filters on one line @shared", async ({
  page,
}) => {
  await open(page, "/create");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "References", exact: true });
  const search = picker.getByRole("textbox", { name: "Search References", exact: true });
  const sort = picker.getByRole("button", { name: "Sort", exact: true });
  const filters = picker.getByRole("button", { name: "Filters", exact: true });
  // Upload shows on Uploads alone.
  const upload = picker.getByRole("button", { name: "Upload", exact: true });
  await expect(upload).toBeHidden();
  const middle = async (l: Locator) => {
    const box = (await l.boundingBox())!;
    return box.y + box.height / 2;
  };
  expect(Math.abs((await middle(search)) - (await middle(sort)))).toBeLessThan(2);
  expect(Math.abs((await middle(search)) - (await middle(filters)))).toBeLessThan(2);
  // On desktop it opens above the composer and within its edges, covering none of it.
  if (!isPhone(page)) {
    const over = (await picker.boundingBox())!,
      form = (await page.getByRole("form", { name: "Composer", exact: true }).boundingBox())!;
    expect(over.y + over.height).toBeLessThanOrEqual(form.y);
    expect(over.x).toBeGreaterThanOrEqual(form.x - 1);
    expect(over.x + over.width).toBeLessThanOrEqual(form.x + form.width + 1);
  }
  // The Filters panel opens over the picker, which stays open beneath it.
  await filters.click();
  const panel = page.getByRole("dialog", { name: "Filters", exact: true });
  const reset = panel.getByRole("button", { name: "Use Default", exact: true });
  await expect(reset).toBeDisabled();
  await pickFilter(panel, "Rating", "Unrated");
  await pickFilter(panel, "Type", "Video");
  await closeFilters(panel);
  await expect(picker).toBeVisible();
  await expect(filters).toContainText("2");
  await filters.click();
  await pickFilter(panel, "Source", "Uploads");
  await closeFilters(panel);
  await expect(upload).toBeVisible();
  await filters.click();
  // Type applies to the gallery alone.
  await expect(panel.getByRole("radiogroup", { name: "Type", exact: true })).toBeHidden();
  await reset.click();
  await expect(filters).not.toContainText(/\d/);
  await closeFilters(panel);
  await expect(picker).toBeVisible();
  await sort.click();
  await page.getByRole("menuitemradio", { name: "Oldest First", exact: true }).click();
  // A changed sort leaves its button plain: the menu's check says which is chosen.
  await expect(sort).toHaveClass(/button--ghost/);
  await sort.click();
  await expect(
    page.getByRole("menuitemradio", { name: "Oldest First", exact: true }),
  ).toBeChecked();
  await page.getByRole("menuitemradio", { name: "Newest First", exact: true }).click();
});

test("The reference picker opens over a gallery with more pages to load @shared", async ({
  page,
}) => {
  await onePage(page);
  await open(page, "/create");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const pictures = page.getByRole("group", { name: "Pictures", exact: true });
  await pictures.locator("button[aria-pressed=false]").first().click();
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(1);
  await expect(page.getByText("Couldn't load the composer.")).toBeHidden();
});

test("References shows only for a model that takes them @shared", async ({ page }) => {
  await open(page, "/create");
  const inputs = page.getByRole("group", { name: "Generation Inputs", exact: true });
  const references = inputs.getByRole("button", { name: "References", exact: true });
  await expect(references).toBeVisible();
  await inputs.getByRole("button", { name: /Fixture Image/ }).click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill("Fixture Cold");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(inputs.getByRole("button", { name: /Fixture Cold/ })).toBeVisible();
  await expect(references).toBeHidden();
});

test("References a model can't take wait hidden in the draft for one that can @shared", async ({
  page,
}) => {
  await open(page, "/create");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const pictures = page.getByRole("group", { name: "Pictures", exact: true });
  await pictures.locator("button[aria-pressed=false]").first().click();
  await page.keyboard.press("Escape");
  const inputs = page.getByRole("group", { name: "Generation Inputs", exact: true });
  const pick = async (name: string) => {
    await inputs
      .getByRole("button", { name: /Fixture (Image|Cold)/ })
      .first()
      .click();
    const picker = page.getByRole("dialog", { name: "Model", exact: true });
    await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill(name);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(picker).toBeHidden();
  };
  const references = inputs.getByRole("button", { name: "References", exact: true });
  await pick("Fixture Cold");
  await expect(references).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "references" })).toBeHidden();
  await pick("Fixture Image");
  await expect(references).toBeVisible();
});

const jobPosts = (page: Page) => {
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/jobs") posts.push(r.url());
  });
  return posts;
};

test("Cmd or Ctrl+Enter in the prompt sends the draft @shared", async ({ page }) => {
  await open(page, "/create");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(unique("A lighthouse"));
  const sent = page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/jobs",
  );
  await page.keyboard.press("ControlOrMeta+Enter");
  await sent;
});

test("Enter in the prompt sends the draft and Shift+Enter makes a new line @shared", async ({
  page,
}) => {
  const posts = jobPosts(page);
  await open(page, "/create");
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  const text = unique("A tide pool");
  await prompt.fill(text);
  await page.keyboard.press("Shift+Enter");
  await expect(prompt).toHaveValue(`${text}\n`);
  expect(posts).toHaveLength(0);
  const sent = page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/jobs",
  );
  await page.keyboard.press("Enter");
  await sent;
});

test("A double tap on the compact Send queues one job", async ({ page }) => {
  const posts = jobPosts(page);
  await (await openComposer(page)).fill(unique("A red kite"));
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/images$/);
  const answered = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/jobs",
  );
  await page.getByRole("button", { name: "Generate", exact: true }).dblclick();
  await answered;
  expect(posts).toHaveLength(1);
});

test("Generate waits for a reference upload to finish @shared", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/reference-assets/upload", async (route) => {
    await held;
    await route.continue();
  });
  await open(page, "/create");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(unique("A paper boat"));
  await page.getByRole("button", { name: "References", exact: true }).click();
  await page.getByLabel("Upload Files", { exact: true }).setInputFiles({
    name: "dot.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  const generate = page
    .getByRole("group", { name: "Generation Actions" })
    .getByRole("button", { name: /^(Generate|Edit)/ });
  await expect(generate).toHaveAttribute("aria-disabled", "true");
  release();
  await expect(generate).not.toHaveAttribute("aria-disabled", "true");
});

test("A press outside the composer collapses it without opening the tile beneath @shared", async ({
  page,
}) => {
  await open(page, "/images");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).click();
  await expect(page).toHaveURL(/\/create/);
  await page.locator(`a[data-id]${shown}`).first().click();
  await expect(page).toHaveURL(/\/images$/);
});

test("Clicking the prompt after Escape opens the composer again @shared", async ({ page }) => {
  await openComposer(page);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).press("Escape");
  await expect(page).toHaveURL(/\/images$/);
  await page.getByRole("textbox", { name: "Prompt", exact: true }).click();
  await expect(page).toHaveURL(/\/create/);
});

test("Generate is in view when the composer opens", async ({ page }) => {
  await openComposer(page);
  await expect(
    page
      .getByRole("group", { name: "Generation Actions" })
      .getByRole("button", { name: /^(Generate|Edit)/ }),
  ).toBeInViewport({ ratio: 1 });
});

test("The model picker picks the first match with Enter @shared", async ({ page }) => {
  await openComposer(page);
  await page
    .getByRole("button", { name: /Fixture Image/ })
    .first()
    .click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill("Fixture Image");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
});

test("Select Subject fills the mask, undoably, and shows why it failed @shared", async ({
  page,
}) => {
  await openComposer(page);
  await page
    .getByRole("button", { name: /Fixture Image/ })
    .first()
    .click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill("Fixture Inpaint");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await page.getByRole("button", { name: "References", exact: true }).click();
  const pictures = page.getByRole("group", { name: "Pictures", exact: true });
  await pictures.locator("button[aria-pressed=false]").first().click();
  await expect(pictures.getByRole("button", { pressed: true })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Paint Mask", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Mask", exact: true });
  // The fake marks the picture's middle as its subject; the mask is opaque where it is painted.
  const middle = () =>
    editor.locator("canvas").evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext("2d")!;
      return ctx.getImageData(c.width / 2, c.height / 2, 1, 1).data[3];
    });
  await expect
    .poll(() => editor.locator("canvas").evaluate((c: HTMLCanvasElement) => c.width))
    .toBeGreaterThan(0);
  const select = editor.getByRole("button", { name: "Select Subject", exact: true });
  await select.click();
  await expect.poll(middle).toBe(255);
  await editor.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(middle).toBe(0);
  await page.route("**/api/media/*/mask", (route) =>
    route.fulfill({ status: 422, json: { error: "Radiance could not read the picture" } }),
  );
  await select.click();
  await expect(editor.getByRole("alert")).toHaveText("Radiance could not read the picture");
  expect(await middle()).toBe(0);
  // A subject still being found can be stopped, and nothing else moves meanwhile.
  await page.unroute("**/api/media/*/mask");
  await page.route("**/api/media/*/mask", () => {});
  const undo = editor.getByRole("button", { name: "Undo", exact: true });
  const before = await undo.boundingBox();
  await select.click();
  await expect(editor.getByRole("status")).toContainText("Selecting Subject…");
  await expect(undo).toBeDisabled();
  await expect(editor.getByRole("button", { name: "Use", exact: true })).toBeDisabled();
  expect(await undo.boundingBox()).toEqual(before);
  await editor.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(editor.getByRole("status")).toBeHidden();
  await expect(select).toBeEnabled();
  await expect(editor.getByRole("alert")).toBeHidden();
});

test("A mask goes with the picture it was painted on @shared", async ({ page }) => {
  await openComposer(page);
  await page
    .getByRole("button", { name: /Fixture Image/ })
    .first()
    .click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill("Fixture Inpaint");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  const references = page.getByRole("button", { name: "References", exact: true });
  await references.click();
  const pictures = page.getByRole("group", { name: "Pictures", exact: true });
  await pictures.locator("button[aria-pressed=false]").first().click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Paint Mask", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Mask", exact: true });
  await editor.getByRole("button", { name: "Select Subject", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Select Subject", exact: true })).toBeEnabled();
  await editor.getByRole("button", { name: "Use", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit Mask", exact: true })).toBeVisible();
  await references.click();
  await pictures.getByRole("button", { pressed: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Paint Mask", exact: true })).toBeVisible();
});

test("A small phone shows Generate without scrolling, but not while typing", async ({ page }) => {
  test.skip(!isPhone(page), "Phones open the composer as a sheet.");
  await page.setViewportSize({ width: 375, height: 667 });
  const prompt = await openComposer(page);
  const sheet = page.getByRole("dialog", { name: "Composer", exact: true });
  const generate = sheet.locator("[data-send]");
  await expect(generate).toBeInViewport({ ratio: 1 });
  await prompt.tap();
  await expect(generate).toBeHidden();
  await sheet.getByRole("button", { name: "Done", exact: true }).tap();
  await expect(generate).toBeInViewport({ ratio: 1 });
  // Android's Back drops the keyboard and leaves focus in the prompt.
  await prompt.tap();
  await page.setViewportSize({ width: 375, height: 367 });
  await expect(generate).toBeHidden();
  // Generate is hidden by the typing already, so the keyboard is waited for by the height Studio
  // has read: WebKit reports a resize a moment late, and one undone before then is never seen.
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--visual-viewport-height"),
      ),
    )
    .toBe("367px");
  // The prompt has all the room above the keyboard but the 2.5rem every sheet leaves at the top.
  const gap = await page.evaluate(
    () => 2.5 * parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  await expect
    .poll(async () => {
      const { y, height } = (await sheet.boundingBox())!;
      return [y, height];
    })
    .toEqual([gap, 367 - gap]);
  await page.setViewportSize({ width: 375, height: 667 });
  await expect(generate).toBeInViewport({ ratio: 1 });
});

test("On a phone, a tap outside the composer returns to the page beneath, from a fresh tab too", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Phones open the composer as a sheet over the page.");
  const outside = async (on: Page, beneath: RegExp) => {
    await on.getByRole("textbox", { name: "Prompt", exact: true }).click();
    await expect(on.getByRole("dialog", { name: "Composer", exact: true })).toBeVisible();
    await expect(on).toHaveURL(/\/create/);
    // Above the risen sheet, whose top is 2.5rem down.
    await on.touchscreen.tap(195, 20);
    await expect(on.getByRole("dialog", { name: "Composer", exact: true })).toBeHidden();
    await expect(on).toHaveURL(beneath);
  };
  await open(page, "/videos");
  await tab(page, "Images").click();
  await expect(page).toHaveURL(/\/images$/);
  await outside(page, /\/images$/);
  // A tab whose first page is the gallery has nothing earlier to fall back to.
  const fresh = await page.context().newPage();
  await open(fresh, "/images");
  await outside(fresh, /\/images$/);
});

test("A prompt written in one tab outlives closing an older one @shared", async ({ page }) => {
  const older = unique("An older harbour"),
    written = unique("A long harbour");
  const field = (on: Page) => on.getByRole("textbox", { name: "Prompt", exact: true });
  await open(page, "/create");
  await field(page).fill(older);
  const newer = await page.context().newPage();
  await open(newer, "/create");
  await field(newer).fill(written);
  // Leaving the page saves as closing its tab does.
  await newer.goto("about:blank");
  // Typed in, the older keeps its own words, and doesn't save them over the newer's as it closes.
  await expect(field(page)).toHaveValue(older);
  await page.goto("about:blank");
  await open(newer, "/create");
  await expect(field(newer)).toHaveValue(written);
});

test("A prompt written straight after another tab's stands once its tab closes @shared", async ({
  page,
}) => {
  const older = unique("An older harbour"),
    written = unique("A long harbour");
  const field = (on: Page) => on.getByRole("textbox", { name: "Prompt", exact: true });
  await open(page, "/create");
  const newer = await page.context().newPage();
  await open(newer, "/create");
  const idle = await page.context().newPage();
  await open(idle, "/create");
  await field(page).fill(older);
  await field(newer).fill(written);
  await newer.goto("about:blank");
  // A tab nobody typed in follows it, and the one typed in keeps its own until it is loaded again.
  await expect(field(idle)).toHaveValue(written);
  await expect(field(page)).toHaveValue(older);
  await page.reload();
  await expect(field(page)).toHaveValue(written);
});

test("On a phone, a tap outside a picker over the composer closes only the picker", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Phones stack the picker's sheet over the composer's.");
  await open(page, "/images");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).tap();
  const composer = page.getByRole("dialog", { name: "Composer", exact: true });
  await expect(composer).toBeVisible();
  await composer
    .getByRole("button", { name: /Fixture Image/ })
    .first()
    .tap();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await expect(picker).toBeVisible();
  await page.touchscreen.tap(195, 20);
  await expect(picker).toBeHidden();
  await expect(composer).toBeVisible();
  await expect(page).toHaveURL(/\/create/);
  await page.touchscreen.tap(195, 20);
  await expect(composer).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
});

test("On a desktop, a click outside a picker over the composer closes only the picker", async ({
  page,
}) => {
  test.skip(isPhone(page), "Phones stack the picker's sheet over the composer's.");
  await open(page, "/create");
  await page.getByRole("button", { name: "Size & Aspect", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Size & Aspect", exact: true });
  await expect(picker).toBeVisible();
  await page.mouse.click(700, 300);
  await expect(picker).toBeHidden();
  await expect(page).toHaveURL(/\/create/);
  await page.mouse.click(700, 300);
  await expect(page).toHaveURL(/\/images$/);
});

test("The output switch links to each gallery page and switches behind the open composer @shared", async ({
  page,
}) => {
  await openComposer(page);
  const output = page.getByRole("navigation", { name: "Output", exact: true });
  await expect(output.getByRole("link", { name: "Image", exact: true })).toHaveAttribute(
    "href",
    "/images",
  );
  await expect(output.getByRole("link", { name: "Video", exact: true })).toHaveAttribute(
    "href",
    "/videos",
  );
  await expect(output.getByRole("link", { name: "Audio", exact: true })).toHaveAttribute(
    "href",
    "/videos?output=audio",
  );
  await output.getByRole("link", { name: "Video", exact: true }).click();
  await expect(page).toHaveURL(/\/create$/);
  await expect(page.locator('.page-view[aria-label="Videos"]:not([data-hidden])')).toHaveCount(1);
  await expect(
    page
      .getByRole("group", { name: "Generation Actions", exact: true })
      .getByRole("button", { name: "Generate Video", exact: true }),
  ).toBeVisible();
  await output.getByRole("link", { name: "Audio", exact: true }).click();
  await expect(page).toHaveURL(/\/create$/);
  // Audio is on Videos' page.
  await expect(page.locator('.page-view[aria-label="Videos"]:not([data-hidden])')).toHaveCount(1);
  await expect(
    page
      .getByRole("group", { name: "Generation Actions", exact: true })
      .getByRole("button", { name: /^Generate (Music|Speech)$/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/videos$/);
});

test("Clear turns into Undo, which puts the draft back, and Shift-click clears it again @shared", async ({
  page,
}) => {
  const prompt = await openComposer(page);
  const text = unique("Lantern");
  await prompt.fill(text);
  const actions = page.getByRole("group", { name: "Generation Actions", exact: true });
  await actions.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(prompt).toHaveValue("");
  const undo = actions.getByRole("button", { name: "Undo", exact: true });
  await undo.click();
  await expect(prompt).toHaveValue(text);
  await expect(undo).toHaveCount(0);
  await actions.getByRole("button", { name: "Clear", exact: true }).click({ modifiers: ["Shift"] });
  await expect(prompt).toHaveValue("");
});

for (const width of [900, 1100, 1300, 1600])
  test(`The output switch, Clear and Generate share the composer's foot row at ${width} px @shared`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await openComposer(page);
    const form = page.getByRole("form", { name: "Composer", exact: true });
    const actions = page.getByRole("group", { name: "Generation Actions", exact: true });
    const generate = actions.getByRole("button", { name: /^Generate/ });
    await expect(generate).toBeVisible();
    await form.screenshot({ path: info.outputPath(`composer-${width}.png`) });
    const middle = async (of: Locator) => {
      const box = (await of.boundingBox())!;
      return Math.round(box.y + box.height / 2);
    };
    const row = await middle(generate);
    expect(await middle(page.getByRole("navigation", { name: "Output", exact: true }))).toBe(row);
    expect(await middle(actions.getByRole("button", { name: "Clear", exact: true }))).toBe(row);
    // An image's chips have a row of their own above it.
    const chips = await middle(page.getByRole("group", { name: "Generation Inputs", exact: true }));
    expect(chips).toBeLessThan(row);
    const recent = (await form.getByRole("button", { name: "Recent", exact: true }).boundingBox())!;
    const copy = (await form
      .getByRole("button", { name: "Copy Prompt", exact: true })
      .boundingBox())!;
    expect(Math.round(recent.y)).toBe(Math.round(copy.y));
  });

test("The composer's chips show short model names whole, in Iterate too @shared", async ({
  page,
}) => {
  for (const path of ["/create", "/iterate"]) {
    await open(page, path);
    const chips = page.getByRole("group", { name: "Generation Inputs", exact: true });
    await expect(chips.getByRole("button", { name: "Compare", exact: true })).toBeVisible();
    await expect(chips.getByRole("button", { name: /Fixture Image/ })).toBeVisible();
    await expect
      .poll(
        () =>
          chips
            .locator(".truncate")
            .evaluateAll((names) => names.filter((n) => n.scrollWidth > n.clientWidth).length),
        { message: `${path} cuts no name` },
      )
      .toBe(0);
  }
});

test("The collapsed composer centres its prompt vertically in the bar", async ({ page }) => {
  await open(page, "/images");
  const form = page.getByRole("form", { name: "Composer", exact: true });
  const prompt = form.getByRole("textbox", { name: "Prompt", exact: true });
  const send = form.locator("[data-send]");
  await expect(send).toBeVisible();
  const [f, p, s, pad] = await Promise.all([
    form.boundingBox(),
    prompt.boundingBox(),
    send.boundingBox(),
    prompt.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        top: parseFloat(style.paddingTop),
        bottom: parseFloat(style.paddingBottom),
        lh: parseFloat(style.lineHeight),
      };
    }),
  ]);
  const mid = (b: { y: number; height: number }) => b.y + b.height / 2;
  // The single-line box sits dead centre in the bar with equal vertical padding, so the text does too.
  expect(Math.abs(p!.height - pad.lh - pad.top - pad.bottom)).toBeLessThan(2);
  expect(pad.top).toBe(pad.bottom);
  expect(Math.abs(mid(p!) - mid(f!))).toBeLessThan(1.5);
  expect(Math.abs(mid(p!) - mid(s!))).toBeLessThan(1.5);
});

test("A phone loading on the composer opens it at its full height", async ({ page }) => {
  test.skip(!isPhone(page), "Desktop's composer is its dock");
  // Its chips arrive over a few frames unless motion is reduced.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Later than the sheet, as they are on a slow connection.
  const loading = page.getByRole("dialog").getByText("Loading Models", { exact: true });
  const late = (route: Route) => loading.waitFor().then(() => route.continue());
  await page.route(/\/api\/models(\?|$)/, late, { times: 1 });
  await page.addInitScript(() => {
    const heights = new Set<number>();
    Object.assign(window, { heights });
    const look = () => {
      const sheet = document.querySelector<HTMLElement>('[role="dialog"]');
      if (sheet) heights.add(sheet.offsetHeight);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await open(page, "/create");
  await expect(page.getByRole("button", { name: "Compare", exact: true })).toBeVisible();
  const heights = await page.evaluate(async () => {
    for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
    return [...(window as unknown as { heights: Set<number> }).heights];
  });
  expect(heights).toHaveLength(1);
});
