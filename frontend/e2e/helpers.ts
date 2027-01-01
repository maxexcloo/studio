// Locators and actions the specs share.
import type { APIRequestContext, Locator, Page } from "@playwright/test";

import { expect, generate, isPhone, open, type Seeded, unique } from "./fixtures";

/** Leaves out what can't be reached: inert, or on a page that isn't shown. */
export const shown = ":not([inert] *, .page-view[data-hidden] *)";

/** A gallery tile by its media ID; generated items are named by model and time, not prompt. */
export const tile = (page: Page, id: number) => page.locator(`a[data-id="${id}"]${shown}`);

/** The gallery search field; phones open it from a button. */
export async function searchGallery(page: Page, text: string) {
  const field = page.getByRole("textbox", { name: "Search Images", exact: true });
  if (isPhone(page) && !(await field.isVisible())) {
    const toggle = page.getByRole("button", { name: "Search Images", exact: true });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  }
  await field.fill(text);
  return field;
}

/**
 * Searches the gallery and waits for the search's own response: where the unsearched listing may
 * already show the same tiles, they can't tell that the filter applied.
 */
export async function searchMedia(page: Page, text: string) {
  const searched = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return url.pathname === "/api/media" && url.searchParams.get("q") === text && r.ok();
  });
  const field = await searchGallery(page, text);
  await searched;
  return field;
}

/**
 * Opens Images searched to a spec's own `count` results, so another spec's arriving can't move the
 * tiles under a tap. Enter gives a phone its toolbar back.
 */
export async function openResults(page: Page, prompt: string, count = 1) {
  await open(page, "/images");
  await (await searchFor(page, prompt, count)).press("Enter");
}

/** Searches the gallery and waits for the filter to apply, which leaves only the `count` matches. */
export async function searchFor(page: Page, text: string, count: number) {
  const field = await searchGallery(page, text);
  await expect(page.locator(`a[data-id]${shown}`)).toHaveCount(count);
  return field;
}

/**
 * Gallery lists stop after one page of two, so fewer items load than match. The next page fails
 * rather than hanging, since navigation waits on a page still loading.
 */
export const onePage = (page: Page) =>
  page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("cursor")) return route.fulfill({ status: 404, json: {} });
    if (!url.searchParams.has("ids")) url.searchParams.set("limit", "2");
    return route.continue({ url: url.toString() });
  });

/**
 * Lists only these items in the galleries, as Studio answers for them in each view and search, and as
 * its live events bring them: another spec's results, a hundred at once from some, would push them off
 * the first page. Gives what lets in one more, whose events so far then arrive.
 */
export async function listOnly(page: Page, request: APIRequestContext, ids: number[]) {
  const own = [...ids];
  const { createdAt } = (await (await request.get(`/api/media/${Math.min(...own)}`)).json()) as {
    createdAt: number;
  };
  await page.addInitScript((ids) => {
    const own = new Set(ids),
      held: { id: number; tell: () => void }[] = [];
    const listen = EventSource.prototype.addEventListener;
    EventSource.prototype.addEventListener = function (
      this: EventSource,
      type: string,
      hear: (event: MessageEvent<string>) => void,
    ) {
      listen.call(this, type, (event: Event) => {
        const message = event as MessageEvent<string>;
        const tell = () => hear.call(this, message);
        const id = type.startsWith("media.") && (JSON.parse(message.data) as { id?: number }).id;
        if (id && !own.has(id)) held.push({ id, tell });
        else tell();
      });
    } as typeof listen;
    Object.assign(window, {
      letIn: (id: number) => {
        own.add(id);
        for (const event of held) if (event.id === id) event.tell();
      },
    });
  }, own);
  await page.route(/\/api\/media\?/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("id") || url.searchParams.has("ids")) return route.fallback();
    url.searchParams.set("from", String(createdAt));
    url.searchParams.set("limit", "100");
    const items: { id: number }[] = [];
    for (;;) {
      const response = await route.fetch({ url: url.href });
      if (!response.ok()) return route.fulfill({ response });
      const body = (await response.json()) as {
        items: { id: number }[] | null;
        nextCursor?: string;
      };
      items.push(...(body.items ?? []).filter((m) => own.includes(m.id)));
      if (!body.nextCursor) return route.fulfill({ json: { ...body, items } });
      url.searchParams.set("cursor", body.nextCursor);
    }
  });
  return (id: number) => {
    own.push(id);
    return page.evaluate(
      (id) => (window as unknown as { letIn: (id: number) => void }).letIn(id),
      id,
    );
  };
}

/** A page or section tab by its exact name. */
export const tab = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Pages", exact: true })
    .getByRole("link", { name, exact: true });

/** The View menu's button, named by the current view. */
export const viewButton = (page: Page, gallery = "Images") =>
  page.getByRole("region", { name: gallery, exact: true }).locator("button[aria-haspopup]").first();

/** The gallery's View button, which holds how its items show. */
export const displayButton = (page: Page, gallery = "Images") =>
  page
    .getByRole("region", { name: gallery, exact: true })
    .getByRole("button", { name: "View", exact: true });

/** Picks an entry from the open menu. */
export const pick = (page: Page, name: string) =>
  page.getByRole("menu").getByText(name, { exact: true }).click();

/**
 * Picks New Character… from an item's open menu, within Character. The test saves someone first: with
 * nobody saved the row is New Character… itself, until another test saves someone under the click.
 */
export async function pickNewCharacter(page: Page) {
  const row = (name: string) => page.getByRole("menuitem", { name, exact: true });
  await row("Character").click();
  await row("New Character…").click();
}

/** Picks a view; the View menu's checked rows keep it open, so Escape closes it. */
export async function chooseView(page: Page, view: string, gallery?: string) {
  await viewButton(page, gallery).click();
  await pick(page, view);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
}

export async function openFilters(page: Page) {
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Filters", exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

/** Picks one option of a filter category: every category shows its options in the open panel. */
export const pickFilter = (panel: Locator, category: string, option: string) =>
  panel
    .getByRole("radiogroup", { name: category, exact: true })
    .getByText(option, { exact: true })
    .click();

/** Closes the Filters panel, which applies each choice as it is made. */
export async function closeFilters(panel: Locator) {
  await panel.page().keyboard.press("Escape");
  await expect(panel).toBeHidden();
}

export const selectionBar = (page: Page) =>
  page.getByRole("toolbar", { name: "Selection", exact: true });

/** The viewer's action buttons, which sit over the media rather than inside it. */
// The Details panel may repeat a name; the bar comes first. Tiles' own buttons don't count.
export const action = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).and(page.locator(":not([data-id] *)")).first();

/** An action of the open viewer's alone: the page under it, such as a chat, has a Recreate and a More too. */
const viewerButton = (page: Page, name: string) =>
  page
    .locator("[data-viewer]")
    .getByRole("button", { name, exact: true })
    .and(page.locator(":not([data-id] *)"))
    .first();

/** Opens a new result in the viewer once its actions show. */
export async function viewNew(page: Page, request: APIRequestContext, text = "A viewed jetty") {
  const prompt = unique(text);
  const [media] = (await generate(request, { prompt })).results;
  await open(page, `/images/${media}`);
  await viewerReady(page);
  return { media: media!, prompt };
}

/** Waits for the viewer's actions, which show once the item has loaded. */
export const viewerReady = (page: Page) => expect(viewerButton(page, "Recreate")).toBeVisible();

/** Runs one of the viewer's item actions: from its bar where that holds it, else through ⋯. */
export async function viewerAction(page: Page, name: string) {
  if (await viewerButton(page, name).count()) return viewerButton(page, name).click();
  await viewerButton(page, "More").click();
  await (name === "New Character…" ? pickNewCharacter(page) : pick(page, name));
}

/**
 * Escape until the viewer is gone, the first one perhaps closing a menu or the prompt. One that
 * took a while to close it isn't followed by another, which would close what lies beneath.
 */
export const closeViewer = (page: Page, beneath: string | RegExp = /\/(images|videos)$/) =>
  expect(async () => {
    const closed = (timeout: number) => expect(page).toHaveURL(beneath, { timeout });
    await closed(1).catch(() => page.keyboard.press("Escape"));
    await closed(500);
  }).toPass();

/** A one-finger sideways swipe at a height, through Chromium's touch input. */
export async function swipe(page: Page, leftwards: boolean, y: number) {
  const cdp = await page.context().newCDPSession(page);
  const [from, to] = leftwards ? [340, 50] : [50, 340];
  const touch = (x: number) => [{ x, y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touch(from) });
  for (let i = 1; i <= 10; i++)
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: touch(from + ((to - from) * i) / 10),
    });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

/** A queued job the fake Radiance never lists, to stand in for Generating work. */
export function queuedJob(prompt: string) {
  const at = Date.now();
  return {
    createdAt: at,
    groupId: 0,
    id: 2 ** 31 - 1,
    kind: "image",
    model: "fixture-image",
    origin: "composer",
    progress: 0,
    prompt,
    title: prompt,
    line: 1,
    results: null,
    retryable: false,
    status: "queued",
    updatedAt: at,
  };
}

/** The ids of every item whose prompt contains `text`, newest first. */
export const matching = async (request: APIRequestContext, text: string) =>
  (
    (await (await request.get(`/api/media?${new URLSearchParams({ q: text })}`)).json()) as {
      items: { id: number }[];
    }
  ).items.map((each) => each.id);

/** Drags with the mouse from a point by `dx` and `dy`, releasing after the page has drawn the drag. */
export async function drag(page: Page, [x, y]: [number, number], dx: number, dy: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  // PhotoSwipe moves the slide on animation frames, so a release before one finds nothing dragged.
  await page.evaluate(
    () => new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame))),
  );
  await page.mouse.up();
}

/**
 * Drags one finger from a point to another, and lifts it unless `hold`: through Chromium's touch
 * input, or as pointer and touch events in WebKit, whose touch input can't be driven here.
 */
export async function touchDrag(
  page: Page,
  [x0, y0]: [number, number],
  [x1, y1]: [number, number],
  hold = false,
  steps = 12,
) {
  const at = (i: number) => ({
    x: x0 + ((x1 - x0) * i) / steps,
    y: y0 + ((y1 - y0) * i) / steps,
  });
  if (page.context().browser()!.browserType().name() === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    const send = (type: "touchStart" | "touchMove" | "touchEnd", i?: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: i === undefined ? [] : [{ ...at(i), id: 1 }],
      });
    await send("touchStart", 0);
    for (let i = 1; i <= steps; i++) await send("touchMove", i);
    const lift = () => send("touchEnd");
    if (!hold) await lift();
    return lift;
  }
  const points = Array.from({ length: steps + 1 }, (_, i) => at(i));
  await page.evaluate(async (points) => {
    // A made-up pointer can't be captured; the drag hears the window either way.
    Element.prototype.setPointerCapture = () => {};
    const target = document.elementFromPoint(points[0]!.x, points[0]!.y)!;
    // A tile that loads mid-drag may take the pressed element's place; the window hears the rest.
    const touch = (type: string, point?: { x: number; y: number }) =>
      // The touched element hears its touch even off the page. WebKit can't construct a TouchEvent.
      target.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          touches: point ? [{ clientX: point.x, clientY: point.y, identifier: 77, target }] : [],
        }),
      );
    const fire = (type: string, { x, y }: { x: number; y: number }) =>
      (target.isConnected ? target : document.body).dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          clientX: x,
          clientY: y,
          isPrimary: true,
          pointerId: 77,
          pointerType: "touch",
        }),
      );
    fire("pointerdown", points[0]!);
    touch("touchstart", points[0]);
    for (const point of points.slice(1)) {
      fire("pointermove", point);
      touch("touchmove", point);
      await new Promise((frame) => requestAnimationFrame(frame));
    }
    Object.assign(window, {
      lift: () => {
        fire("pointerup", points.at(-1)!);
        touch("touchend");
      },
    });
  }, points);
  const lift = () => page.evaluate(() => void (window as never as { lift: () => void }).lift());
  if (!hold) await lift();
  return lift;
}

const names = ["Ink Wash", "Film Grain", "Soft Light", "Hidden Helper", "Turbo Steps"];

/** A catalogue of LoRAs for this page alone, so the shared one stays as other specs expect. */
export async function withLoras(page: Page, seeded: Seeded) {
  const id = (title: string) => title.toLowerCase().replaceAll(" ", "-");
  await page.route(/\/api\/library\/loras\?/, (route) =>
    route.fulfill({ json: { data: names.map((t) => ({ id: id(t), rank: 8 })) } }),
  );
  await page.route(/\/api\/library\/loras\/usage/, (route) =>
    route.fulfill({
      json: {
        items: [{ name: id(names[0]!), uses: 3, latest: seeded.media[0] }],
      },
    }),
  );
  await page.route(/\/api\/library\/items\/loras/, (route) =>
    route.fulfill({
      json: {
        items: names.map((name, i) => ({
          id: id(name),
          kind: "loras",
          name,
          description: i === 0 ? "Loose brush lines on rough paper." : "",
          installed: true,
          uncensored: false,
          version: 1,
          reviewed: { by: "", at: 1 },
          data: {
            family: i % 2 ? "Flux" : "SDXL",
            triggers: i === 0 ? ["inkwash", "wet brush"] : [],
            strength: 0.7,
            ...(i === 0 && { strengthRange: [0.4, 1.1], source: "https://example.com/ink" }),
            ...(name === "Hidden Helper" && { hidden: true }),
            ...(name === "Turbo Steps" && { role: "speed" }),
          },
        })),
      },
    }),
  );
}

/** Shows Administration as if these plugins were off, each holding only the settings given. */
export async function pluginsOff(page: Page, off: Record<string, Record<string, unknown>>) {
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    const me = await response.json();
    await route.fulfill({
      response,
      json: { ...me, enabledPlugins: me.enabledPlugins.filter((p: string) => !(p in off)) },
    });
  });
  await page.route("**/api/admin/settings", async (route) => {
    const response = await route.fetch();
    const list: { key: string }[] = await response.json();
    await route.fulfill({
      response,
      json: list.map((s) => {
        const [block, id, ...rest] = s.key.split(".");
        const field = rest.join(".");
        return block === "plugins" && id in off
          ? { ...s, source: "", value: off[id]![field] ?? (field === "enabled" ? false : null) }
          : s;
      }),
    });
  });
}

/** Opens the header's Queue popover. */
export async function openActivity(page: Page) {
  // WebKit's phone load can be interrupted by the app's own reload to the same address.
  await expect(() => open(page, "/images")).toPass();
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const queue = page.getByRole("dialog", { name: /^Activity/ });
  await expect(queue).toBeVisible();
  return queue;
}

/** Swipes the open viewer on to the next item or back, by touch on Chromium's phone and by key elsewhere. */
export async function turn(page: Page, onwards: boolean) {
  const engine = page.context().browser()!.browserType().name();
  if (!isPhone(page) || engine !== "chromium")
    return page.keyboard.press(onwards ? "ArrowRight" : "ArrowLeft");
  // A swipe caught while the last one still slides may not carry.
  const current = page.locator(".pswp__item:not([aria-hidden='true'])");
  await expect.poll(async () => Math.abs((await current.boundingBox())!.x)).toBeLessThan(1);
  await swipe(page, onwards, page.viewportSize()!.height / 2);
}

/** Turns the open viewer until it shows `item`; a turn made before the list has loaded goes nowhere. */
export async function turnTo(page: Page, onwards: boolean, item: number) {
  const shown = new RegExp(`/(images|videos)/${item}(\\?|$)`);
  await expect(async () => {
    if (!shown.test(page.url())) await turn(page, onwards);
    await expect(page).toHaveURL(shown, { timeout: 1000 });
  }).toPass();
}

/** Closes a viewer opened over another page: a phone's by dragging it down, else by Escape. */
export async function closeOver(page: Page, back: RegExp) {
  const { height, width } = page.viewportSize()!;
  await expect(async () => {
    // Once it has gone, a drag or key would reach the page beneath.
    if (await page.locator(".pswp").count()) {
      if (isPhone(page)) await drag(page, [width / 2, height / 2], 0, 300);
      else await page.keyboard.press("Escape");
    }
    await expect(page).toHaveURL((url) => back.test(url.pathname), { timeout: 500 });
  }).toPass();
  await expect(page.locator(".pswp")).toHaveCount(0);
}
