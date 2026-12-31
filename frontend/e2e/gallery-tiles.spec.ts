import { expect, generate, isPhone, open, test, unique, viewer } from "./fixtures";
import { displayButton, searchFor, searchGallery, shown, tile, viewButton } from "./helpers";

test("Related tiles show what sets them apart, in full in a phone's Details", async ({
  page,
  request,
}) => {
  const prompt = unique("A stepped cove");
  const [eight] = (await generate(request, { prompt, seed: 1, steps: 8 })).results;
  await generate(request, { prompt, seed: 1, steps: 4 });
  // Its own preferences, kept from other tests' changes to the shared account.
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/preferences", (route) =>
    route.fulfill({ json: { tileDifferences: "always" } }),
  );
  await open(page, "/images");
  await searchFor(page, prompt, 2);
  if (!isPhone(page)) {
    // Desktop writes the line under the tile.
    await expect(page.getByText("8 Steps", { exact: true })).toBeVisible();
    return;
  }
  await expect(tile(page, eight!)).toContainText("8 Steps");
  await tile(page, eight!).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Details", exact: true }).click();
  const details = page.getByRole("dialog", { name: "Details", exact: true });
  await expect(details.getByText("Differs From Its Run", { exact: true })).toBeVisible();
  await expect(details.getByText("Composer", { exact: true })).toBeVisible();
  await expect(details.getByText("8", { exact: true })).toBeVisible();
});

test("A tile's menu keeps Chat About This with Similar, and a desktop shows it all", async ({
  page,
  request,
}) => {
  const prompt = unique("A listed cove");
  const [made] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  await tile(page, made!).click({ button: "right" });
  const menu = page.getByRole("menu");
  // Dividers and rows in order, so they sit in one group.
  await expect
    .poll(() =>
      menu
        .locator("[role=menuitem], [role=separator], hr")
        .evaluateAll((rows) => rows.map((r) => r.textContent?.trim() || "—").join(" ")),
    )
    // Character lists whoever other tests have saved.
    .toMatch(
      /— Add to Collection Add to Dream Project (New Character…|Character) Chat About This Continue in Iterate Review Run Save as Recipe… Similar —/,
    );
  if (isPhone(page)) return;
  // The whole menu fits a laptop's height without scrolling.
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await menu.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
});

test("The gallery opens in Default, and a phone's Grid is even squares edge to edge while a desktop's tiles keep their corners", async ({
  page,
  request,
}) => {
  const prompt = unique("A tiled cove");
  const made = (await generate(request, { prompt, count: 2 })).results;
  await open(page, "/images");
  await displayButton(page).click();
  await expect(page.getByRole("menuitemradio", { name: "Default", exact: true })).toBeChecked();
  await page.getByRole("menuitemradio", { name: "Grid", exact: true }).click();
  await searchFor(page, prompt, 2);
  const boxes = await Promise.all(made.map(async (id) => (await tile(page, id).boundingBox())!));
  const radius = await tile(page, made[0]!).evaluate((el) => getComputedStyle(el).borderRadius);
  if (!isPhone(page)) {
    expect(radius).not.toBe("0px");
    return;
  }
  expect(radius).toBe("0px");
  const [first, second] = [...boxes].sort((a, b) => a.x - b.x);
  expect(first!.x).toBe(0);
  expect(second!.x).toBe(first!.x + first!.width);
  expect(second!.y).toBe(first!.y);
  for (const b of boxes) expect(Math.abs(b.width - b.height)).toBeLessThanOrEqual(1);
});

test("A video's tile shows its length in a pill of its own", async ({ page, request }) => {
  const clip = { kind: "video", model: "fixture-video" };
  const [made] = (await generate(request, { prompt: unique("A timed clip") }, "done", clip))
    .results;
  await open(page, "/videos");
  // The length leads; a desktop's time follows in its own pill.
  const lengths = tile(page, made!).getByText(/^\d+:\d\d$/);
  await expect(lengths.first()).toBeVisible();
});

test("A result arriving above leaves the tiles in view where they are", async ({
  page,
  request,
}) => {
  const cove = unique("A held cove");
  const made: number[] = [];
  for (let i = 0; i < 10; i++)
    made.unshift(...(await generate(request, { prompt: `${cove} ${i}`, count: 4 })).results);
  await open(page, "/images");
  // A search scrolls the gallery to the top once its results arrive.
  const searched = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/media" && r.url().includes("held"),
  );
  await searchGallery(page, cove);
  await searched;
  // Scrolled down, so the new result lands above the view.
  const held = tile(page, made[12]!);
  const top = () => held.evaluate((el) => el.getBoundingClientRect().top);
  // The search's own return to the top runs two frames after it, which can follow the response.
  await expect(async () => {
    await held.evaluate(async (el) => {
      el.scrollIntoView({ block: "start" });
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    });
    expect(await top()).toBeLessThan(200);
  }).toPass();
  const before = await held.boundingBox();
  const [arrived] = (await generate(request, { prompt: `${cove} 10` })).results;
  await expect(tile(page, arrived!)).toBeAttached();
  const after = await held.boundingBox();
  expect(Math.abs(after!.x - before!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);
});

test("Failed runs stay out of the gallery, Dream's and the rest @shared", async ({ page }) => {
  const job = (id: number, origin: string) => ({
    action: "",
    createdAt: Date.now(),
    error: `Run ${id} broke`,
    groupId: id,
    id,
    kind: "image",
    model: "fixture-image",
    origin,
    progress: 0,
    prompt: `Job ${id}`,
    provider: "radiance",
    requestSummary: {},
    results: null,
    retryable: true,
    status: "failed",
    updatedAt: Date.now(),
  });
  await page.route("**/api/jobs?*", (route) =>
    route.fulfill({ json: { items: [job(1, "dream"), job(2, "composer")] } }),
  );
  await open(page, "/images");
  await expect(page.getByRole("button", { name: "Activity", exact: true })).toBeVisible();
  await expect(page.getByText("Run 1 broke", { exact: true })).toBeHidden();
  await expect(page.getByText("Run 2 broke", { exact: true })).toBeHidden();
});

test("A tapped menu row does not also tap the tile beneath it", async ({ page, request }) => {
  test.skip(!isPhone(page), "A late click follows a touch screen's tap");
  await generate(request, { prompt: unique("A pier under the menu") });
  await open(page, "/images");
  await expect(page.locator(`a[data-id]${shown}`).first()).toBeVisible();
  await viewButton(page).tap();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  // Wait for Popper to position the menu, then pick a menu row (preferring All) that lies over a tile.
  let point: { x: number; y: number } | undefined;
  await expect(async () => {
    point = await menu.evaluate((el) => {
      const m = el.getBoundingClientRect();
      if (m.top <= 0) return undefined;
      const rows = [...el.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
      const tiles = [
        ...document.querySelectorAll("a[data-id]:not([inert] *, .page-view[data-hidden] *)"),
      ];
      for (const row of rows) {
        const r = row.getBoundingClientRect();
        for (const tile of tiles) {
          const t = tile.getBoundingClientRect();
          const [left, right] = [Math.max(r.left, t.left), Math.min(r.right, t.right)];
          const [top, bottom] = [Math.max(r.top, t.top), Math.min(r.bottom, t.bottom)];
          if (left < right && top < bottom) return { x: (left + right) / 2, y: (top + bottom) / 2 };
        }
      }
      return undefined;
    });
    expect(point).toBeTruthy();
  }).toPass();
  // A phone's mouse events and click can arrive after the menu has gone: hold the tap's own back
  // and send them once it has. Held back whole, or a click on a row still closing would follow
  // its link and load the page anew.
  await page.evaluate(() => {
    for (const type of ["mousedown", "mouseup", "click"])
      window.addEventListener(
        type,
        (e) => {
          if (!e.isTrusted) return;
          e.stopImmediatePropagation();
          e.preventDefault();
        },
        true,
      );
  });
  await page.touchscreen.tap(point!.x, point!.y);
  await expect(page.getByRole("menu")).toBeHidden();
  await page.evaluate(({ x, y }) => {
    const options = { bubbles: true, cancelable: true, clientX: x, clientY: y };
    const beneath = document.elementFromPoint(x, y)!;
    for (const type of ["mousedown", "mouseup", "click"])
      beneath.dispatchEvent(new MouseEvent(type, options));
  }, point!);
  await expect(page).toHaveURL(/\/images$/);
  await expect(viewer(page)).toBeHidden();
});

test("A drag across a menu scrolls it and chooses nothing", async ({ page }) => {
  test.skip(!isPhone(page), "Touch drags belong to touch screens");
  await open(page, "/images");
  await viewButton(page).tap();
  const menu = page.getByRole("menu");
  const row = menu.locator('[role="menuitemradio"][aria-checked="false"]').first();
  // Each row ends in its count, which other specs' results change; the label is what a drag mustn't.
  const label = (texts: string[]) => texts.map((t) => t.replace(/\d+$/, ""));
  const checked = menu.locator('[aria-checked="true"]');
  const before = label(await checked.allTextContents());
  // A finger that lands on a row and drags up the list, as WebKit reports it when the list can't
  // scroll any further: the touch keeps the row it pressed and ends there.
  await row.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = (y: number) => ({
      bubbles: true,
      cancelable: true,
      clientX: r.left + r.width / 2,
      clientY: y,
      isPrimary: true,
      pointerId: 7,
      pointerType: "touch",
    });
    const y = r.top + r.height / 2;
    el.dispatchEvent(new PointerEvent("pointerdown", at(y)));
    el.dispatchEvent(new PointerEvent("pointermove", at(y - 40)));
    el.dispatchEvent(new PointerEvent("pointerup", at(y - 40)));
  });
  await expect(menu).toBeVisible();
  await expect.poll(async () => label(await checked.allTextContents())).toEqual(before);
});

test("Opening a menu closes the one already open", async ({ page }) => {
  await open(page, "/images");
  const tiles = page.locator(`a[data-id]${shown}`);
  const menus = page.getByRole("menu");
  const tileRow = menus.getByRole("menuitem", { name: "Select", exact: true });
  await viewButton(page).click();
  await expect(menus).toHaveCount(1);
  // Held as an element, once opened builds the menu's own trigger: a modal hold menu hides the
  // page, the View button included, from role queries.
  const view = (await viewButton(page).elementHandle())!;
  await tiles.first().dispatchEvent("contextmenu", { bubbles: true, cancelable: true });
  await expect(menus).toHaveCount(1);
  await expect(tileRow).toBeVisible();
  // A menu opened from a control, here by its key, closes the hold menu.
  await view.dispatchEvent("keydown", { bubbles: true, key: "Enter" });
  await expect(menus).toHaveCount(1);
  await expect(tileRow).toBeHidden();
});

test("A tile's menu shows key letters only with a keyboard, and Revoke Links once it has a link", async ({
  page,
  request,
}) => {
  const prompt = unique("A linked dune");
  const [made] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  const like = page.getByRole("menuitem", { name: /^Like/ });
  const revoke = page.getByRole("menuitem", { name: "Revoke Links", exact: true });
  // Escape closes one menu level at a time.
  const close = async () => {
    while (await page.getByRole("menu").count()) await page.keyboard.press("Escape");
  };
  const openMenu = () => tile(page, made!).click({ button: "right" });
  // Its links are asked for as its menu first opens.
  const known = page.waitForResponse((r) => r.url().endsWith(`/api/plugins/shares/media/${made}`));
  await openMenu();
  await expect(like).toHaveText(isPhone(page) ? "Like" : "LikeF");
  await known;
  await expect(revoke).toHaveCount(0);
  await close();
  await request.post(`/api/plugins/shares/media/${made}`);
  await page.reload();
  await searchFor(page, prompt, 1);
  await openMenu();
  await expect(revoke).toBeVisible();
  await revoke.click();
  await expect(page.getByText("Links revoked.", { exact: true })).toBeVisible();
  await close();
  await openMenu();
  await expect(like).toBeVisible();
  await expect(revoke).toHaveCount(0);
});

for (const path of ["/images", "/videos", "/videos?output=audio"])
  test(`${path}: Filters stays on the left, and Sort leads the right-hand actions (after Zoom on desktop)`, async ({
    page,
  }) => {
    await open(page, path);
    const x = async (role: "button" | "slider" | "textbox", name: string | RegExp) =>
      (await page.getByRole(role, { name, exact: true }).first().boundingBox())!.x;
    const order = isPhone(page)
      ? [
          await x("button", /^Filters/),
          await x("button", /^Search /),
          await x("button", /^Sort/),
          await x("button", "Select"),
          await x("button", "View"),
          await x("button", "Import"),
        ]
      : [
          await x("button", /^Filters/),
          await x("textbox", /^Search /),
          await x("slider", "Zoom"),
          await x("button", /^Sort/),
          await x("button", "Select"),
          await x("button", "Import"),
        ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    if (!isPhone(page)) {
      // The gap sits between search and Zoom.
      expect(order[2]! - order[1]!).toBeGreaterThan(200);
    }
  });

test("Hiding badges keeps a tile's More button in its top-right corner", async ({
  page,
  request,
}) => {
  const prompt = unique("A pinned corner");
  const [made] = (await generate(request, { prompt })).results;
  await page.route(/\/api\/events/, () => {});
  await page.route("**/api/preferences", (route) =>
    route.fulfill({ json: { tileBadges: "never", tileActions: "always" } }),
  );
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  const card = tile(page, made!);
  const cardBox = (await card.boundingBox())!;
  const moreBox = (await card.getByRole("button", { name: "More", exact: true }).boundingBox())!;
  // Top-right corner: closer to the tile's right edge than its left edge.
  expect(moreBox.x - cardBox.x).toBeGreaterThan(cardBox.width / 2);
});

test("A run's tile shows its takes as the mouse skims its lower edge", async ({
  page,
  request,
}) => {
  test.skip(isPhone(page), "Only a mouse skims");
  const prompt = unique("A skimmed cove");
  const run = await generate(request, { prompt, count: 3 });
  await open(page, "/images?view=runs");
  await searchFor(page, prompt, 1);
  const folded = page.locator(`a[data-id]${shown}`);
  // Its takes mount with the first skim.
  await expect(folded.locator("img")).toHaveCount(1);
  const box = (await folded.boundingBox())!;
  // The oldest take sits at the left.
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.9);
  await expect(folded.locator("img").last()).toHaveAttribute(
    "src",
    new RegExp(`/api/media/${run.results[0]}/`),
  );
  await expect(folded.locator("img")).toHaveCount(2);
});
