import type { Page } from "@playwright/test";

import { chatRuns, expect, generate, isPhone, open, test, unique, viewer } from "./fixtures";
import {
  action,
  closeViewer,
  pick,
  searchFor,
  selectionBar,
  tab,
  tile,
  viewButton,
  viewerAction,
  viewerReady,
  viewNew,
} from "./helpers";
import { browser, openSource, pickFromMark } from "./helpers-browse";

/** Settings' or Administration's layer, named on phones by the section its title picks. */
const settings = (page: Page) =>
  page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: "Close", exact: true }) });

test("Back and Forward step through pages, and a menu between them keeps Forward", async ({
  page,
}) => {
  test.skip(isPhone(page), "Desktop's history");
  await open(page, "/images");
  await tab(page, "Videos").click();
  await expect(page).toHaveURL(/\/videos$/);
  await tab(page, "Chat").click();
  await expect(page).toHaveURL(/\/chat/);
  await page.goBack();
  await expect(page).toHaveURL(/\/videos$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await viewButton(page).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await page.goForward();
  await expect(page).toHaveURL(/\/videos$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/chat/);
});

test("Back with a menu open leaves the page and closes the menu", async ({ page }) => {
  test.skip(isPhone(page), "Desktop's history");
  await open(page, "/images");
  await tab(page, "Videos").click();
  await viewButton(page, "Videos").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(page.getByRole("menu")).toBeHidden();
});

test("Back closes the viewer in one step from any item, and Forward opens it again", async ({
  page,
  request,
}) => {
  test.skip(isPhone(page), "Desktop's history");
  const prompt = unique("A lantern on the stair");
  await generate(request, { prompt });
  const [last] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await searchFor(page, prompt, 2);
  await tile(page, last!).click();
  await viewerReady(page);
  await page.keyboard.press("ArrowRight");
  await expect(page).not.toHaveURL(new RegExp(`/images/${last}$`));
  const next = page.url();
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(viewer(page)).toBeHidden();
  await page.goForward();
  await expect(page).toHaveURL(next);
  await viewerReady(page);
});

test("Back closes Settings after a section switch, and Forward opens it again", async ({
  page,
}) => {
  test.skip(isPhone(page), "Desktop's history");
  await open(page, "/images");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(settings(page)).toBeVisible();
  await settings(page).getByRole("link", { name: "Appearance", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(settings(page)).toBeHidden();
  await page.goForward();
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await expect(settings(page)).toBeVisible();
});

test("A phone's Back closes an open menu and stays on the page", async ({ page }) => {
  test.skip(!isPhone(page), "Phones keep an entry for each menu");
  await open(page, "/images");
  await tab(page, "Videos").click();
  await viewButton(page, "Videos").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(page).toHaveURL(/\/videos$/);
});

test("A phone's selection keeps its Back on its own page, never on another it was left for", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Phones keep an entry for each mode");
  await open(page, "/images");
  await page.getByRole("button", { name: "Select", exact: true }).first().click();
  await expect(selectionBar(page)).toBeVisible();
  await tab(page, "Videos").click();
  await expect(page).toHaveURL(/\/videos$/);
  await tab(page, "Audio").click();
  await expect(page).toHaveURL(/\/audio$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/videos$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(selectionBar(page)).toBeVisible();
  await page.goBack();
  await expect(selectionBar(page)).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
});

test("A reload over a menu's and Browse's entries leaves no press that does nothing", async ({
  page,
}) => {
  await open(page, "/images");
  await open(page, "/administration/loras");
  await settings(page).getByRole("button", { name: "More", exact: true }).first().click();
  const asked: string[][] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === "/api/plugins/civitai/models") asked.push(url.searchParams.getAll("kind"));
  });
  await pick(page, "Browse Civitai");
  await browser(page).getByRole("link", { name: "Ink Wash", exact: true }).click();
  // It asks for its list once, already of LoRAs, so no tile is replaced under the press.
  expect(asked).toEqual([["lora"]]);
  const detail = page.getByRole("dialog", { name: "Viewer", exact: true });
  const browse = browser(page);
  await expect(detail).toBeVisible();
  await page.reload();
  await expect(detail).toBeVisible();
  await page.goBack();
  await expect(detail).toBeHidden();
  await expect(browse).toBeVisible();
  await expect(settings(page)).toHaveCount(0);
  // The keys are Browse's, though Administration loaded again with it.
  if (isPhone(page)) await page.goBack();
  else await page.keyboard.press("Escape");
  await expect(browse).toBeHidden();
  await expect(page).toHaveURL(/\/administration\/loras$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
});

test("A notification's page opens clear of the sheet that was open, which Back brings back", async ({
  page,
  seeded,
}) => {
  await open(page, "/images");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const activity = page.getByRole("dialog", { name: /^Activity/ });
  await expect(activity).toBeVisible();
  // As the service worker posts a tapped notification's address.
  await page.evaluate(
    (open) =>
      navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { open } })),
    new URL(`/chat/${seeded.conversation}`, page.url()).href,
  );
  await expect(page).toHaveURL(/\/chat\//);
  await expect(activity).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(activity).toBeVisible();
});

test("The tab's title names what shows, and what a layer over it does @shared", async ({
  page,
}) => {
  await open(page, "/images");
  await expect(page).toHaveTitle("Images · Studio");
  await tab(page, "Videos").click();
  await expect(page).toHaveTitle("Videos · Studio");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await settings(page).getByRole("link", { name: "Appearance", exact: true }).click();
  await expect(page).toHaveTitle("Appearance · Settings · Studio");
  await page.goBack();
  await expect(page).toHaveTitle("Videos · Studio");
  await openSource(page, "Civitai");
  await expect(page).toHaveTitle("Civitai · Studio");
});

test("Forward onto a narrowing since removed steps straight back", async ({ page, request }) => {
  test.skip(isPhone(page), "Desktop's history");
  const [id] = (await generate(request, { prompt: unique("A narrowed shoal") })).results;
  await open(page, "/videos");
  await page.evaluate((to) => {
    const link = Object.assign(document.createElement("a"), { href: to });
    document.body.append(link);
    link.click();
  }, `/images?ids=${id}`);
  const chip = page.getByRole("button", { name: "Remove Chat Results", exact: true });
  await expect(chip).toBeVisible();
  await expect(tile(page, id!)).toBeVisible();
  await expect(page.getByRole("button", { name: "Found 1", exact: true })).toBeVisible();
  await chip.click();
  await expect(chip).toBeHidden();
  await page.goForward();
  await expect(page).toHaveURL(/\/images$/);
  await expect(chip).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/videos$/);
});

test("Show Run goes back to the viewer in one step, and the gallery beneath is whole again @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A run by the weir");
  const [id] = (await generate(request, { prompt, count: 2 })).results;
  await open(page, "/images");
  await tile(page, id!).click();
  await viewerReady(page);
  await page.getByRole("link", { name: "Show Run", exact: true }).click();
  const chip = page.getByRole("button", { name: /^Remove Run: / });
  await expect(chip).toBeVisible();
  await expect(viewer(page)).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/images/${id}$`));
  await viewerReady(page);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(viewer(page)).toBeHidden();
  await expect(chip).toBeHidden();
});

test("Details' model filters the gallery, Back returns to the viewer over the gallery as it was, and a tag then searches it whole @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A model by the weir");
  const [id] = (await generate(request, { prompt })).results;
  // An event would bring the item back as Studio holds it.
  await page.route(/\/api\/events/, () => {});
  // Captions tag an item only once a model writes them, so each read of it carries one here.
  await page.route(/\/api\/media[?/]/, async (route) => {
    const response = await route.fetch();
    if (!response.headers()["content-type"]?.includes("json")) return route.fulfill({ response });
    const json = await response.json();
    for (const m of json.items ?? [json]) if (m.id === id) m.tags = ["weir"];
    await route.fulfill({ response, json });
  });
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  await tile(page, id!).click();
  await viewerReady(page);
  const model = page.getByTitle("Show in Gallery", { exact: true });
  const name = (await model.textContent())!.trim();
  await model.click();
  await expect(viewer(page)).toBeHidden();
  const chip = page.getByRole("button", { name: `Remove ${name}`, exact: true });
  await expect(chip).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/images/${id}$`));
  await viewerReady(page);
  // The gallery beneath is as it was left.
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(chip).toBeHidden();
  await expect(page.getByRole("button", { name: "Found 1", exact: true })).toBeVisible();
  await expect(tile(page, id!)).toBeVisible();
  await tile(page, id!).click();
  await viewerReady(page);
  // A tag searches the whole gallery, whatever it was filtered to.
  await page.getByRole("button", { name: "weir", exact: true }).click();
  await expect(viewer(page)).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Search Images", exact: true })).toHaveValue(
    "weir",
  );
  await expect(chip).toBeHidden();
  await expect(tile(page, id!)).toBeVisible();
});

test("Activity opens again when Back returns from the Settings it linked to @shared", async ({
  page,
}) => {
  await open(page, "/videos");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const activity = page.getByRole("dialog", { name: "Activity", exact: true });
  await activity.getByRole("button", { name: "Open Workers", exact: true }).click();
  await expect(page).toHaveURL(/\/administration\/workers$/);
  await expect(activity).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/videos$/);
  await expect(activity).toBeVisible();
  await activity.getByRole("button", { name: "Open Workers", exact: true }).click();
  await settings(page).getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).toHaveURL(/\/videos$/);
  await expect(activity).toBeVisible();
});

test("Back closes a dialog alone, and a sheet's Close takes its entry back @shared", async ({
  page,
}) => {
  await open(page, "/images");
  await open(page, "/dream-settings/projects");
  const library = settings(page);
  await library.getByRole("button", { name: "New Project", exact: true }).click();
  const form = page.getByRole("dialog", { name: "New Project", exact: true });
  await expect(form).toBeVisible();
  await page.goBack();
  await expect(form).toBeHidden();
  await expect(library).toBeVisible();
  await expect(page).toHaveURL(/\/dream-settings\/projects$/);
  const length = await page.evaluate(() => history.length);
  await library.getByRole("link", { name: "Coastal Light", exact: true }).click();
  const project = page.getByRole("dialog", { name: "Coastal Light", exact: true });
  await expect(project).toBeVisible();
  await project.getByRole("button", { name: "Close", exact: true }).click();
  await expect(project).toBeHidden();
  await expect(page).toHaveURL(/\/dream-settings\/projects$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  expect(await page.evaluate(() => history.length)).toBe(length);
});

test("A reload inside Civitai keeps its one entry, and Forward onto a closed dialog stays in it @shared", async ({
  page,
}) => {
  await open(page, "/videos");
  await openSource(page, "Civitai");
  await browser(page).getByRole("link", { name: "Ink Wash", exact: true }).click();
  // A model opens in the viewer.
  const detail = page.getByRole("dialog", { name: "Viewer", exact: true });
  await expect(detail).toBeVisible();
  await page.goBack();
  await expect(detail).toBeHidden();
  await page.goForward();
  await expect(browser(page)).toBeVisible();
  await page.reload();
  await expect(browser(page)).toBeVisible();
  await pickFromMark(page, "Studio");
  await expect(browser(page)).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/videos$/);
});

test("Administration keeps its search across a round trip to the composer @shared", async ({
  page,
}) => {
  await open(page, "/images");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Administration", exact: true }).click();
  const library = settings(page);
  await expect(page).toHaveURL(/\/administration$/);
  await open(page, "/administration/models");
  const search = library.getByRole("textbox", { name: "Search Models", exact: true });
  await search.fill("Fixture Image");
  await library.getByRole("button", { name: "More for Fixture Image", exact: true }).click();
  await pick(page, "Use in Composer");
  await expect(page).toHaveURL(/\/create$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/administration\/models$/);
  await expect(search).toHaveValue("Fixture Image");
});

test("A phone's Back steps up from a submenu, leaving its menu open", async ({ page, request }) => {
  test.skip(!isPhone(page), "Phones drill into submenus");
  await viewNew(page, request, "A drilled-in buoy");
  await action(page, "More").click();
  const row = page.getByRole("menuitem", { name: "Add to Collection", exact: true });
  await row.tap();
  const up = page.getByRole("menu").getByRole("button", { name: "Back", exact: true });
  await expect(up).toBeVisible();
  await page.goBack();
  await expect(up).toBeHidden();
  await expect(row).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("menu")).toBeHidden();
  await viewerReady(page);
});

test.describe("In iOS Safari", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });

  test("Studio takes no history entries, and its own Close and Back still work", async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(!isPhone(page) || browserName !== "webkit", "iOS Safari");
    const prompt = unique("A swipe-proof reef");
    const [id] = (await generate(request, { prompt })).results;
    await open(page, "/images");
    const length = await page.evaluate(() => history.length);
    await tab(page, "Videos").click();
    await expect(page).toHaveURL(/\/videos$/);
    await viewButton(page, "Videos").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    await expect(settings(page)).toBeVisible();
    await settings(page).getByRole("button", { name: "Close", exact: true }).click();
    await expect(settings(page)).toBeHidden();
    await expect(page).toHaveURL(/\/videos$/);
    await tab(page, "Images").click();
    await searchFor(page, prompt, 1);
    await tile(page, id!).click();
    await viewerReady(page);
    await closeViewer(page);
    await expect(page).toHaveURL(/\/images$/);
    expect(await page.evaluate(() => history.length)).toBe(length);
  });

  test("Browse shows its address without taking an entry, and a reload opens it again", async ({
    page,
    browserName,
  }) => {
    test.skip(!isPhone(page) || browserName !== "webkit", "iOS Safari");
    await open(page, "/videos");
    const length = await page.evaluate(() => history.length);
    await page.getByRole("button", { name: "Studio", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Civitai", exact: true }).click();
    await expect(browser(page)).toBeVisible();
    await expect(page).toHaveURL(/\/browse\/civitai\/models\?sort=/);
    expect(await page.evaluate(() => history.length)).toBe(length);
    await page.reload();
    await expect(browser(page)).toBeVisible();
    await expect(page).toHaveURL(/\/browse\/civitai\/models\?sort=/);
    // Leaving returns to the page it was opened over.
    await pickFromMark(page, "Studio");
    await expect(browser(page)).toBeHidden();
    await expect(page).toHaveURL(/\/videos$/);
  });

  test("Closing the composer returns to the viewer it opened from, then to the gallery", async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(!isPhone(page) || browserName !== "webkit", "iOS Safari");
    const prompt = unique("A trail by the mole");
    const [id] = (await generate(request, { prompt })).results;
    await open(page, "/images");
    const length = await page.evaluate(() => history.length);
    await searchFor(page, prompt, 1);
    await tile(page, id!).click();
    await viewerReady(page);
    await viewerAction(page, "Recreate");
    await pick(page, "Recreate in Composer");
    const composer = page.getByRole("dialog", { name: "Composer", exact: true });
    await expect(composer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(composer).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/images/${id}$`));
    await viewerReady(page);
    await closeViewer(page);
    await expect(page).toHaveURL(/\/images$/);
    expect(await page.evaluate(() => history.length)).toBe(length);
  });

  test("A gallery narrowed from the viewer has a Back to it", async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(!isPhone(page) || browserName !== "webkit", "iOS Safari");
    const prompt = unique("A run past the groyne");
    const [id] = (await generate(request, { prompt, count: 2 })).results;
    await open(page, `/images/${id}`);
    await viewerReady(page);
    await action(page, "Details").click();
    await page.getByRole("link", { name: "Show Run", exact: true }).click();
    const chip = page.getByRole("button", { name: /^Remove Run: / });
    await expect(chip).toBeVisible();
    await page
      .getByRole("region", { name: "Images", exact: true })
      .getByRole("button", { name: "Back", exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/images/${id}$`));
    await viewerReady(page);
    await closeViewer(page);
    await expect(chip).toBeHidden();
  });

  test("A chat opened from the list goes back to the list", async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(!isPhone(page) || browserName !== "webkit", "iOS Safari");
    const title = unique("Back to the list");
    const id = await chatRuns(request, title, [unique("One")]);
    await open(page, "/images");
    await tab(page, "Chat").click();
    await page.getByRole("link", { name: new RegExp(`^${title} `) }).click();
    await expect(page).toHaveURL(new RegExp(`/chat/${id}$`));
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByRole("link", { name: new RegExp(`^${title} `) })).toBeVisible();
  });
});
