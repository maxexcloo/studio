import type { Page } from "@playwright/test";

import { expect, isPhone, test, unique, upload } from "./fixtures";
import { openFilters, touchDrag } from "./helpers";
import {
  browser,
  expectCompact,
  importSelected,
  openSource,
  pickFromMark,
  sheet,
} from "./helpers-browse";
import { civitaiMedia } from "./upstream";

/** Civitai's media host, which the stand-in API names, answers in the browser. */
async function civitaiPictures(page: Page) {
  await page.context().route(`${civitaiMedia}/**`, (route) =>
    route.fulfill({
      contentType: "image/gif",
      body: Buffer.from("R0lGODlhAQABAAAAACw=", "base64"),
    }),
  );
}

const viewer = (page: Page) => page.getByRole("dialog", { name: "Viewer", exact: true });

/** A model's Details: beside its pictures on desktop, a sheet on a phone. */
async function modelDetails(page: Page) {
  await expect(viewer(page)).toBeAttached();
  if (!isPhone(page)) return page.getByRole("complementary", { name: "Details", exact: true });
  await page.getByRole("button", { name: "Details", exact: true }).click();
  return sheet(page, "Details");
}

async function openModel(page: Page) {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByRole("link", { name: "Ink Wash", exact: true }).click();
  return modelDetails(page);
}

test("Civitai lists models and opens one in the viewer with its version, trigger words and licence", async ({
  page,
}) => {
  const model = await openModel(page);
  await expect(model.getByRole("heading", { name: "Ink Wash", exact: true })).toBeVisible();
  await expect(model.getByText(/^LoRA · Flux\.1 D/)).toBeVisible();
  await expect(model.getByRole("button", { name: /^Version/ })).toHaveText("v2");
  await expect(model.getByRole("button", { name: /^inkwash/ })).toBeVisible();
  await expect(model.getByText(/Credit required/)).toBeVisible();
  await expect(page.getByRole("status", { name: "Current Result" })).toHaveText("1 / 1");
});

test("A pasted Civitai link opens its model, which the address keeps over a reload @shared", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const search = browser(page).getByRole("textbox", { name: "Search Civitai", exact: true });
  await search.fill("https://civitai.com/models/7/ink-wash?modelVersionId=70");
  await search.press("Enter");
  await expect(viewer(page)).toBeAttached();
  await expect(page).toHaveURL(/\/browse\/civitai\/models\/7\?.*modelVersionId=70/);
  await page.reload();
  const model = await modelDetails(page);
  await expect(model.getByRole("heading", { name: "Ink Wash", exact: true })).toBeVisible();
  // Back closes the model and leaves the listing.
  await page.goBack();
  await expect(viewer(page)).toHaveCount(0);
  await expect(browser(page)).toBeVisible();
});

test("A model's Details lead with its tags, and pin Save under what scrolls", async ({ page }) => {
  const model = await openModel(page);
  const top = async (name: string) =>
    (await model.getByRole("heading", { name, exact: true }).boundingBox())!.y;
  expect(await top("Tags")).toBeLessThan(await top("File"));
  expect(await top("File")).toBeLessThan(await top("Stats"));
  // Pinned at the foot, wherever the info is scrolled to.
  const save = (await model.getByRole("button", { name: /^Saved?$/ }).boundingBox())!;
  const panel = (await model.boundingBox())!;
  expect(save.y + save.height).toBeGreaterThan(panel.y + panel.height - 48);
});

test("A model's other version takes the viewer's place, and one without pictures opens as a sheet", async ({
  page,
}) => {
  await civitaiPictures(page);
  // The stand-in's model with an older version of two pictures and an oldest of none.
  await page.route("**/api/plugins/civitai/models/7", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    const [first] = json.modelVersions;
    const picture = first.images[0];
    json.modelVersions.push(
      {
        ...first,
        id: 71,
        name: "v0.9",
        images: [12, 13].map((id) => ({ ...picture, url: picture.url.replace("9", String(id)) })),
      },
      { ...first, id: 72, name: "v0.1", images: [] },
    );
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Civitai");
  await browser(page).getByRole("link", { name: "Ink Wash", exact: true }).click();
  const model = await modelDetails(page);
  const place = page.getByRole("status", { name: "Current Result" });
  await expect(place).toHaveText("1 / 1");
  await model.getByRole("button", { name: /^Version/ }).click();
  await page.getByRole("option", { name: /^v0\.9/ }).click();
  await expect(place).toHaveText("1 / 2");
  await expect(model.getByRole("button", { name: /^Version/ })).toHaveText("v0.9");
  await model.getByRole("button", { name: /^Version/ }).click();
  await page.getByRole("option", { name: /^v0\.1/ }).click();
  await expect(viewer(page)).toHaveCount(0);
  await expect(sheet(page, "Ink Wash").getByRole("button", { name: /^Version/ })).toHaveText(
    "v0.1",
  );
});

test("Civitai's Type filter narrows the listing @shared", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const panel = await openFilters(page);
  const asked = page.waitForRequest((r) => {
    const url = new URL(r.url());
    return (
      url.pathname === "/api/plugins/civitai/models" && url.searchParams.get("kind") === "lora"
    );
  });
  await panel.getByText("LoRAs", { exact: true }).click();
  await asked;
});

test("Civitai bookmarks a model and lists it under Saved @shared", async ({ page }) => {
  const model = await openModel(page);
  // Specs share the account's bookmarks, and none removes one.
  const add = model.getByRole("button", { name: "Save", exact: true });
  if (await add.isVisible()) await add.click();
  await expect(model.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
  // A phone's Details close first, then the viewer.
  if (isPhone(page)) await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toHaveCount(0);
  await browser(page).getByText("Saved", { exact: true }).click();
  await expect(browser(page).getByRole("link", { name: "Ink Wash", exact: true })).toBeVisible();
});

test("Civitai saves an image to a new collection, which Saved narrows to", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  const tile = browser(page).getByRole("link", { name: "Image by painter", exact: true });
  await tile.first().click({ button: "right" });
  // One Save in the menu: Saved, the collections and a new one, a step in.
  await expect(page.getByRole("menuitem", { name: /^Save/ })).toHaveCount(1);
  await page.getByRole("menuitem", { name: "Save to Collection", exact: true }).click();
  await page.getByRole("menuitem", { name: "New Collection…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save to Collection", exact: true });
  const name = unique("Herons");
  await dialog.getByRole("textbox", { name: "New Collection", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Add Collection", exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name, exact: true })).toBeChecked();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await browser(page).getByText("Saved", { exact: true }).click();
  await browser(page).getByRole("button", { name: "Collection", exact: true }).click();
  await page.getByRole("menu").getByText(name, { exact: true }).click();
  await expect(tile).toHaveCount(1);
  await expect(browser(page).getByRole("link", { name: "Ink Wash", exact: true })).toBeHidden();
});

test("Civitai's images narrow to those with a prompt, and search reads it", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  const tile = browser(page).getByRole("link", { name: "Image by painter", exact: true });
  await expect(tile).toHaveCount(2);
  const search = browser(page).getByRole("textbox", { name: "Search Civitai", exact: true });
  await search.fill("heron");
  await expect(tile).toHaveCount(1);
  await expect(browser(page).getByText("1 of the 2 images read so far")).toBeVisible();
  await search.fill("");
  await expect(tile).toHaveCount(2);
});

test("A Civitai image's prompt goes to Composer, and the browser returns where it was", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  await (await modelDetails(page)).getByRole("button", { name: "Use Prompt", exact: true }).click();
  await expect(page).toHaveURL(/\/create$/);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "a heron in ink wash",
  );
  await page.goBack();
  await page.getByRole("button", { name: "Studio", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Civitai", exact: true }).click();
  await expect(browser(page).getByRole("radio", { name: "Images", exact: true })).toBeChecked();
});

test("A Civitai image becomes a composer reference once imported", async ({ page, request }) => {
  await civitaiPictures(page);
  // Studio's server can't reach the stand-in's picture host, so the import answers with an upload.
  const id = await upload(request, "civitai-heron.png", [40, 90, 160]);
  const imported = await (await request.get(`/api/media/${id}`)).json();
  let imports = 0;
  await page.route("**/api/plugins/civitai/media/*/import", (route) => {
    imports++;
    return route.fulfill({ json: imported });
  });
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  await page.getByRole("toolbar").getByRole("button", { name: "Reference", exact: true }).click();
  await expect(page).toHaveURL(/\/create$/);
  expect(imports).toBe(1);
});

test("Civitai's filters ask Civitai for several ratings, a creator and a tag @shared", async ({
  page,
}) => {
  await openSource(page, "Civitai");
  const panel = await openFilters(page);
  const asked = page.waitForRequest((r) => {
    const url = new URL(r.url());
    return (
      url.pathname === "/api/plugins/civitai/models" &&
      url.searchParams.get("rating") === "3" &&
      url.searchParams.get("username") === "painter" &&
      url.searchParams.get("tag") === "ink"
    );
  });
  const rating = panel.getByRole("group", { name: "Rating", exact: true });
  await rating.getByText("PG", { exact: true }).click();
  await rating.getByText("PG-13", { exact: true }).click();
  await panel.getByRole("textbox", { name: "Creator", exact: true }).fill("painter");
  await panel.getByRole("textbox", { name: "Creator", exact: true }).press("Enter");
  await panel.getByRole("textbox", { name: "Tag", exact: true }).fill("ink");
  await panel.getByRole("textbox", { name: "Tag", exact: true }).press("Enter");
  await asked;
});

test("Civitai lists videos in their own tab", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByText("Videos", { exact: true }).click();
  await expect(
    browser(page).getByRole("link", { name: "Video by painter", exact: true }),
  ).toBeVisible();
});

test("Selected Civitai images import together", async ({ page, request }) => {
  await civitaiPictures(page);
  const id = await upload(request, "civitai-selected.png", [90, 40, 160]);
  const imported = await (await request.get(`/api/media/${id}`)).json();
  let imports = 0;
  await page.route("**/api/plugins/civitai/media/*/import", (route) => {
    imports++;
    return route.fulfill({ json: imported });
  });
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  await browser(page)
    .getByRole("button", { name: "Image by painter", exact: true })
    .first()
    .click();
  await browser(page).getByRole("button", { name: "Image by painter", exact: true }).nth(1).click();
  await importSelected(page);
  await expect(page.getByText("Imported 2 to Images")).toBeVisible();
  expect(imports).toBe(2);
});

test("A saved Civitai search says so, reopens with its filters and is renamed and deleted from its menu", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const term = unique("Moss");
  const search = browser(page).getByRole("textbox", { name: "Search Civitai", exact: true });
  await search.fill(term);
  await search.press("Enter");
  const searches = browser(page).getByRole("button", { name: "Saved Searches", exact: true });
  const row = (name: string | RegExp) => page.getByRole("menuitem", { name });
  const saved = (name: string | RegExp) => page.getByRole("menuitemradio", { name });
  // It asks its name first, offering the listing's: from its own button while nothing is saved,
  // else from the menu.
  const field = page.getByRole("textbox", { name: "Name", exact: true });
  await searches
    .or(browser(page).getByRole("button", { name: "Save Search", exact: true }))
    .click();
  await expect(field.or(row("Save Search…"))).toBeVisible();
  if (!(await field.isVisible())) await row("Save Search…").click();
  await expect(field).toHaveValue(new RegExp(`^Models · "${term}"`));
  await field.press("Enter");
  // Renamed from its own menu, it opens again from any other listing.
  await searches.click();
  await row("Rename Search…").click();
  const name = unique("Mossy");
  await field.fill(name);
  await field.press("Enter");
  await browser(page).getByText("Videos", { exact: true }).click();
  await searches.click();
  await saved(name).click();
  await expect(browser(page).getByRole("radio", { name: "Models", exact: true })).toBeChecked();
  await expect(search).toHaveValue(term);
  await searches.click();
  await expect(saved(name)).toHaveAttribute("aria-checked", "true");
  await row("Delete Search").click();
  const deleted = page.waitForResponse((r) => r.request().method() === "DELETE" && r.ok());
  await page
    .getByRole("dialog", { name: "Delete Search", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await deleted;
  // Gone from the menu, or with nothing left saved the menu itself gives way to Save Search.
  const lone = browser(page).getByRole("button", { name: "Save Search", exact: true });
  await expect(searches.or(lone)).toBeVisible();
  if (await searches.isVisible()) await searches.click();
  await expect(saved(name)).toHaveCount(0);
});

test("A LoRA installs from its tile's menu, and its tile says how far it is @shared", async ({
  page,
}) => {
  await civitaiPictures(page);
  // Installing needs studio-agent beside Radiance, which these tests run without.
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  let started = false;
  const download = {
    id: "ink-wash",
    name: "ink-wash.safetensors",
    url: "https://civitai.com/api/download/models/70",
    state: "downloading",
    received: 42,
    total: 100,
  };
  await page.route("**/api/plugins/library/files", (route) =>
    route.fulfill({ json: { files: [], downloads: started ? [download] : [] } }),
  );
  await page.route("**/api/plugins/civitai/model-versions/70/install", (route) => {
    started = true;
    return route.fulfill({ json: download });
  });
  await openSource(page, "Civitai");
  await browser(page)
    .getByRole("link", { name: "Ink Wash", exact: true })
    .click({ button: "right" });
  const asked = page.waitForRequest("**/api/plugins/civitai/model-versions/70/install");
  await page.getByRole("menuitem", { name: "Install", exact: true }).click();
  await asked;
  await page.reload();
  await expect(browser(page).getByText("Installing 42%")).toBeVisible();
});

test("Browse has its own address: a reload keeps it and Back closes it in one step", async ({
  page,
}) => {
  await openSource(page, "Civitai");
  await expect(page).toHaveURL(/\/browse\/civitai\/models\?sort=/);
  await page.reload();
  await expect(browser(page)).toBeVisible();
  await expect(page).toHaveURL(/\/browse\/civitai\/models\?sort=/);
  await page.goBack();
  await expect(browser(page)).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
});

test("Civitai's address names the tab, its sort and the image open: a reload keeps them and older links still open", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  await expect(page).toHaveURL(/\/browse\/civitai\/images\?sort=Most\+Reactions&period=Month$/);
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  await expect(viewer(page)).toBeAttached();
  await expect(page).toHaveURL(/\/browse\/civitai\/images\/\d+\?sort=/);
  await page.reload();
  await expect(viewer(page)).toBeAttached();
  await expect(page).toHaveURL(/\/browse\/civitai\/images\/\d+\?sort=/);
  await page.goBack();
  await expect(viewer(page)).toHaveCount(0);
  await expect(browser(page).getByRole("radio", { name: "Images", exact: true })).toBeChecked();
  await expect(page).toHaveURL(/\/browse\/civitai\/images\?sort=Most\+Reactions&period=Month$/);
  // A link from before Browse had addresses of its own.
  await page.goto("/images?civitai=models%3Fopen%3D7");
  const model = await modelDetails(page);
  await expect(model.getByRole("heading", { name: "Ink Wash", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/browse\/civitai\/models\/7\?/);
});

test("One press moves between Civitai, Reddit and Studio, each kept as it was", async ({
  page,
}) => {
  const go = (source: "Civitai" | "Reddit") => pickFromMark(page, source);
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByText("Videos", { exact: true }).click();
  await go("Reddit");
  await expect(page).toHaveURL(/\/browse\/reddit\/hot$/);
  await expect(browser(page).getByRole("textbox", { name: "Search Civitai" })).toHaveCount(0);
  await go("Civitai");
  await expect(browser(page).getByRole("radio", { name: "Videos", exact: true })).toBeChecked();
  await go("Reddit");
  await browser(page).getByRole("button", { name: "Back to Studio", exact: true }).click();
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/images$/);
});

test("Civitai opens as a feed under a header of two lines, on every tab", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  for (const tab of ["Models", "Images", "Videos"]) {
    await browser(page).getByText(tab, { exact: true }).click();
    const card = browser(page).locator("[data-tile]").first();
    await expect(
      card
        .getByRole("button", { name: "Save", exact: true })
        .or(card.getByRole("button", { name: "Saved", exact: true })),
    ).toBeVisible();
    await expectCompact(page);
  }
});

test("A creator's listing keeps the header to two lines, and one press leaves it", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  const panel = await openFilters(page);
  await panel.getByRole("textbox", { name: "Creator", exact: true }).fill("painter");
  await panel.getByRole("textbox", { name: "Creator", exact: true }).press("Enter");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expectCompact(page);
  const creator = browser(page).getByRole("button", { name: "Remove By painter", exact: true });
  await creator.click();
  await expect(creator).toHaveCount(0);
});

test("A swipe up on a Civitai image shows its details, and a drag down closes them, then it", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Desktop shows Details as a panel");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  const viewer = page.getByRole("dialog", { name: "Viewer", exact: true });
  const details = page.getByRole("dialog", { name: "Details", exact: true });
  await expect(viewer).toBeAttached();
  await expect(async () => {
    await touchDrag(page, [195, 500], [195, 250]);
    await expect(details).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expect(details.getByText("a heron in ink wash")).toBeVisible();
  const title = (await details.getByRole("heading", { name: "Details" }).boundingBox())!;
  await touchDrag(page, [195, title.y + 5], [195, 830]);
  await expect(details).toBeHidden();
  await expect(viewer).toBeAttached();
  await touchDrag(page, [195, 350], [195, 700]);
  await expect(viewer).toHaveCount(0);
});

test("A Civitai card links to Civitai, and while selecting a press on its name selects it @shared", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const card = browser(page).getByRole("link", { name: "Ink Wash", exact: true });
  await expect(card).toHaveAttribute("href", /^https:\/\/civitai\.com\/models\/7/);
  await browser(page).getByRole("button", { name: "Select", exact: true }).click();
  // The card's link covers its name, so the press lands where the name shows.
  await browser(page)
    .getByRole("heading", { name: "Ink Wash", exact: true })
    .click({ force: true });
  await expect(
    browser(page).getByRole("button", { name: "Ink Wash", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("Civitai's zoom steps its columns and keeps them after a reload", async ({ page }) => {
  test.skip(isPhone(page), "A phone pinches instead.");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const view = () => browser(page).getByRole("button", { name: "View", exact: true }).click();
  const zoom = async () => {
    await view();
    await page.getByRole("menuitemradio", { name: "Grid", exact: true }).click();
    return browser(page).getByRole("slider", { name: "Zoom" });
  };
  const slider = await zoom();
  const before = await slider.getAttribute("aria-valuetext");
  await page.getByRole("button", { name: "Zoom In", exact: true }).click();
  const after = await slider.getAttribute("aria-valuetext");
  expect(after).not.toBe(before);
  await page.reload();
  await expect(await zoom()).toHaveAttribute("aria-valuetext", after!);
});

test("A Civitai card pages through its samples in place and plays a video there", async ({
  page,
}) => {
  await civitaiPictures(page);
  // The stand-in's model with two more samples.
  await page.route("**/api/plugins/civitai/models?*", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    const images = json.items?.[0]?.modelVersions?.[0]?.images;
    const first = images?.[0];
    if (first)
      for (const id of [12, 13]) images.push({ ...first, url: first.url.replace("9", String(id)) });
    await route.fulfill({ response: res, json });
  });
  await openSource(page, "Civitai");
  const card = browser(page).locator("article[data-tile='model:7']");
  await expect(card.getByText("1 of 3")).toBeVisible();
  await card.getByRole("button", { name: "Next", exact: true }).click();
  await expect(card.getByText("2 of 3")).toBeVisible();
  await card.getByRole("button", { name: "Open 2 of 3", exact: true }).press("ArrowRight");
  await expect(card.getByText("3 of 3")).toBeVisible();
  await expect(card.getByRole("button", { name: "Next", exact: true })).toHaveCount(0);
  await card.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(card.getByText("2 of 3")).toBeVisible();

  // WebKit stalls on a routed video, so it fails to load in place of the stand-in's picture.
  await page.route(`${civitaiMedia}/*.mp4`, (route) => route.abort());
  await browser(page).getByText("Videos", { exact: true }).click();
  const video = browser(page).locator("article[data-tile='media:10']");
  await video.getByRole("button", { name: "Play", exact: true }).click();
  await expect(video.locator("video")).toBeAttached();
  await expect(video.getByRole("button", { name: /^(Mute|Unmute)$/ })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Viewer", exact: true })).toHaveCount(0);
  await video.getByRole("button", { name: "Open in Viewer", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Viewer", exact: true })).toBeAttached();
});

test("One sort menu picks Civitai's sort and its time range, kept per kind of listing @shared", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const sort = browser(page).getByRole("button", { name: /^Sort/ });
  const row = (name: string) => page.getByRole("menuitemradio", { name, exact: true });
  await browser(page).getByText("Images", { exact: true }).click();
  const asked = page.waitForRequest(
    (r) => /\/civitai\/media\?/.test(r.url()) && /period=Week/.test(r.url()),
  );
  await sort.click();
  await row("Most Collected · This Week").click();
  expect(new URL((await asked).url()).searchParams.get("sort")).toBe("Most Collected");
  await expect(sort).toHaveText("Most Collected · This Week");
  // Models keep their own.
  await browser(page).getByText("Models", { exact: true }).click();
  await sort.click();
  await expect(row("Most Collected · This Week")).toHaveCount(0);
  await expect(page.getByRole("menuitemradio", { checked: true })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await browser(page).getByText("Images", { exact: true }).click();
  await sort.click();
  await expect(row("Most Collected · This Week")).toHaveAttribute("aria-checked", "true");
});

test("Back steps through Civitai's tabs and items before it leaves Browse", async ({ page }) => {
  test.skip(isPhone(page), "Desktop's history");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByText("Images", { exact: true }).click();
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  const details = page.getByRole("complementary", { name: "Details", exact: true });
  await details.getByRole("button", { name: /^Ink Wash/ }).click();
  await expect(details.getByRole("heading", { name: "Ink Wash", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/browse\/civitai\/models\/7\?/);
  await page.goBack();
  await expect(page).toHaveURL(/\/browse\/civitai\/images\/9\?/);
  await expect(viewer(page)).toBeAttached();
  await page.goBack();
  await expect(viewer(page)).toHaveCount(0);
  await expect(browser(page).getByRole("radio", { name: "Images", exact: true })).toBeChecked();
  // Then the tab it came from, in the page too, and only then Studio.
  await browser(page).getByRole("button", { name: "Back", exact: true }).click();
  await expect(browser(page).getByRole("radio", { name: "Models", exact: true })).toBeChecked();
  await browser(page).getByText("Images", { exact: true }).click();
  await page.goBack();
  await expect(browser(page).getByRole("radio", { name: "Models", exact: true })).toBeChecked();
  await expect(browser(page)).toBeVisible();
  await page.goBack();
  await expect(browser(page)).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
});
