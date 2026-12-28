import { expect, isPhone, test, unique, upload } from "./fixtures";
import { openFilters, touchDrag } from "./helpers";
import {
  browser,
  civitaiPictures,
  civitaiViewer as viewer,
  expectCompact,
  expectPlaceMenu,
  expectTab,
  modelDetails,
  openModel,
  openSource,
  pickFromMark,
  placeAction,
  places,
  searchBox,
  showPlace,
  sheet,
  showTab,
} from "./helpers-browse";
import { civitaiMedia } from "./upstream";

test("Civitai lists models and opens one in the viewer with its version, trigger words and licence", async ({
  page,
}) => {
  const model = await openModel(page);
  await expect(model.getByText("Ink Wash", { exact: true }).first()).toBeVisible();
  await expect(model.getByText(/^LoRA · Flux\.1 D/)).toBeVisible();
  await expect(model.getByRole("button", { name: /^Version v/ })).toHaveText("v2");
  await expect(model.getByRole("button", { name: /^inkwash/ })).toBeVisible();
  await expect(model.getByText(/Credit Required/)).toBeVisible();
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
  await expect(page).toHaveURL(/\/browse\/civitai\/models\/7\?.*version=70/);
  await page.reload();
  const model = await modelDetails(page);
  await expect(model.getByText("Ink Wash", { exact: true }).first()).toBeVisible();
  // Back closes the model and leaves the listing.
  await page.goBack();
  await expect(viewer(page)).toHaveCount(0);
  await expect(browser(page)).toBeVisible();
});

test("A model's Details say where it came from before its version, and pin its version under what scrolls", async ({
  page,
}) => {
  const model = await openModel(page);
  const top = async (name: string) =>
    (await model.getByRole("heading", { name, exact: true }).boundingBox())!.y;
  // One Version group holds the version's facts and its file.
  expect(await top("Origin")).toBeLessThan(await top("Version"));
  await expect(model.getByRole("heading", { name: /^(File|Stats)$/ })).toHaveCount(0);
  // Pinned at the foot, wherever the info is scrolled to.
  const version = (await model.getByRole("button", { name: /^Version v/ }).boundingBox())!;
  const panel = (await model.boundingBox())!;
  expect(version.y + version.height).toBeGreaterThan(panel.y + panel.height - 48);
  // Save and Like stay in the viewer's bar, not Details.
  await expect(model.getByRole("button", { name: /^(Save|Like)/ })).toHaveCount(0);
});

test("A long list of tags folds to two rows behind Show All", async ({ page }) => {
  await page.route("**/api/plugins/civitai/models/7", async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    json.tags = Array.from({ length: 40 }, (_, i) => `tag ${String(i).padStart(2, "0")}`);
    await route.fulfill({ response: res, json });
  });
  const model = await openModel(page);
  const last = model.getByRole("button", { name: "tag 39", exact: true });
  await expect(model.getByRole("button", { name: "tag 00", exact: true })).toBeVisible();
  await expect(last).not.toBeInViewport();
  await model.getByRole("button", { name: "Show All (40)", exact: true }).click();
  await expect(last).toBeInViewport();
  await model.getByRole("button", { name: "Show Less", exact: true }).click();
  await expect(last).not.toBeInViewport();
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
  await model.getByRole("button", { name: /^Version v/ }).click();
  // Beside the viewer the list opens inside it, so it is dark as the viewer is.
  if (!isPhone(page))
    await expect(page.locator('html [data-theme="dark"] [role="listbox"]')).toBeVisible();
  await page.getByRole("option", { name: /^v0\.9/ }).click();
  await expect(place).toHaveText("1 / 2");
  await expect(model.getByRole("button", { name: /^Version v/ })).toHaveText("v0.9");
  // A reload keeps the version chosen.
  await page.reload();
  await expect(place).toHaveText("1 / 2");
  await expect((await modelDetails(page)).getByRole("button", { name: /^Version v/ })).toHaveText(
    "v0.9",
  );
  await model.getByRole("button", { name: /^Version v/ }).click();
  await page.getByRole("option", { name: /^v0\.1/ }).click();
  await expect(viewer(page)).toHaveCount(0);
  await expect(sheet(page, "Ink Wash").getByRole("button", { name: /^Version v/ })).toHaveText(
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

test("Liking a Civitai model lists it under Liked @shared", async ({ page }) => {
  await openModel(page);
  // A phone's Details close first.
  if (isPhone(page)) await page.keyboard.press("Escape");
  const like = page
    .locator("[data-chrome]")
    .getByRole("toolbar")
    .getByRole("button", { name: /^(Undo )?Like$/ });
  // Specs share the account's likes, and none removes one.
  if ((await like.getAttribute("aria-pressed")) !== "true") await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(viewer(page)).toHaveCount(0);
  await showPlace(page, "Liked");
  await expect(browser(page).getByRole("link", { name: "Ink Wash", exact: true })).toBeVisible();
});

test("Civitai puts an image in a new collection, which Liked narrows to", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  const tile = browser(page).getByRole("link", { name: "Image by painter", exact: true });
  await tile.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to Collection", exact: true }).click();
  await page.getByRole("menuitem", { name: "New Collection…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Collection", exact: true });
  const name = unique("Herons");
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await showPlace(page, name);
  await expect(tile).toHaveCount(1);
  await expect(browser(page).getByRole("link", { name: "Ink Wash", exact: true })).toBeHidden();
});

test("Civitai's images narrow to those with a prompt, and search reads it", async ({ page }) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  const tile = browser(page).getByRole("link", { name: "Image by painter", exact: true });
  await expect(tile).toHaveCount(2);
  const search = await searchBox(page, "Search Civitai");
  await search.fill("heron");
  await expect(tile).toHaveCount(1);
  await expect(browser(page).getByText("1 of the 2 images read so far")).toBeVisible();
  await search.fill("");
  await expect(tile).toHaveCount(2);
});

test("A Civitai image still loading in the viewer shows the small loading sign until it arrives", async ({
  page,
}) => {
  await civitaiPictures(page);
  // Civitai's pictures are held back from the start, as a phone's card fetches them ahead.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.context().route(`${civitaiMedia}/**`, async (route) => {
    await held;
    await route.fallback();
  });
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  const sign = page.getByRole("status", { name: "Loading", exact: true });
  await expect(sign).toBeVisible();
  release();
  await expect(sign).toHaveCount(0);
});

test("A Civitai image names what made it: its model on the tile, and each model and LoRA with its version and strength in Details", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  const tile = browser(page).locator("[data-tile='media:9']");
  await expect(tile.getByText("inkpunk_v3", { exact: true })).toBeAttached();
  await tile.getByRole("link", { name: "Image by painter", exact: true }).click();
  const details = await modelDetails(page);
  const generation = details.locator("section", {
    has: page.getByText("Models & LoRAs", { exact: true }),
  });
  // Its model comes first, by its file's name as Civitai doesn't list it.
  await expect(generation.getByRole("listitem").first()).toContainText("inkpunk_v3");
  // Its name opens the model in Browse.
  const lora = generation.getByRole("link", { name: /^Ink Wash/ });
  await expect(generation.getByRole("listitem").filter({ hasText: "Ink Wash" })).toContainText(
    /Ink Wash.*0\.8.*LoRA · v2.*Soft ink washes\./,
  );
  await lora.click();
  await expect(page).toHaveURL(/\/browse\/civitai\/models\/7\?/);
});

test("A Civitai image's prompt goes to the composer over its viewer, and Back returns to the image", async ({
  page,
  browserName,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  // In the viewer's ⋯; Details repeat none of it.
  await expect(viewer(page)).toBeAttached();
  await page
    .locator("[data-chrome]")
    .getByRole("toolbar")
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Use Prompt", exact: true }).click();
  const composer = page.getByRole("dialog", { name: "Composer", exact: true });
  await expect(composer.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "a heron in ink wash",
  );
  // An iPhone keeps no history of its own to step back through.
  if (isPhone(page) && browserName === "webkit") return;
  // Back returns to the image it was used from, then its listing.
  await page.goBack();
  await expect(composer).toBeHidden();
  await expect(viewer(page)).toBeAttached();
  await expect(page).toHaveURL(/\/browse\/civitai\/images\/\d+/);
  await page.goBack();
  await expect(viewer(page)).toHaveCount(0);
  await expectTab(page, "Images");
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
  await showTab(page, "Images");
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  await page.getByRole("toolbar").getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Reference in Composer/ }).click();
  const composer = page.getByRole("dialog", { name: "Composer", exact: true });
  await expect(composer).toBeVisible();
  expect(imports).toBe(1);
  await page.keyboard.press("Escape");
  await expect(composer).toBeHidden();
  await expect(viewer(page)).toBeAttached();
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
  await showTab(page, "Videos");
  await expect(
    browser(page).getByRole("link", { name: "Video by painter", exact: true }),
  ).toBeVisible();
});

test("A saved Civitai search says so, reopens under any kind and is renamed and deleted from the places menu", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const term = unique("Moss");
  const search = await searchBox(page, "Search Civitai");
  await search.fill(term);
  await search.press("Enter");
  const row = (name: string | RegExp) => page.getByRole("menuitem", { name });
  const saved = (name: string | RegExp) => page.getByRole("menuitemradio", { name });
  // It asks its name first, offering the listing's.
  const field = page.getByRole("textbox", { name: "Name", exact: true });
  await places(page).click();
  await row("Save Search…").click();
  await expect(field).toHaveValue(`"${term}"`);
  await field.press("Enter");
  await expectPlaceMenu(page, ["Rename Search…"], "Delete Search");
  // Renamed from the places menu, it opens again from any other listing, under every kind.
  await (await placeAction(page, "Rename Search…")).click();
  const name = unique("Mossy");
  await field.fill(name);
  await field.press("Enter");
  await showPlace(page, "All");
  await expect(page).not.toHaveURL(new RegExp(`q=${term.replace(" ", "\\+")}`));
  await showPlace(page, name);
  await expect(places(page)).toHaveAccessibleName(`Places: ${name}`);
  await expect(page).toHaveURL(new RegExp(`q=${term.replace(" ", "\\+")}`));
  await showTab(page, "Images");
  await expect(places(page)).toHaveAccessibleName(`Places: ${name}`);
  await places(page).click();
  await expect(saved(name)).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await (await placeAction(page, "Delete Search")).click();
  const deleted = page.waitForResponse((r) => r.request().method() === "DELETE" && r.ok());
  await page
    .getByRole("dialog", { name: "Delete Search", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await deleted;
  await places(page).click();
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
  await page.route("**/api/library/files", (route) =>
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
  await showTab(page, "Images");
  await expect(page).toHaveURL(/\/browse\/civitai\/images\?sort=Most\+Reactions&period=Month$/);
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  await expect(viewer(page)).toBeAttached();
  await expect(page).toHaveURL(/\/browse\/civitai\/images\/\d+\?sort=/);
  await page.reload();
  await expect(viewer(page)).toBeAttached();
  await expect(page).toHaveURL(/\/browse\/civitai\/images\/\d+\?sort=/);
  await page.goBack();
  await expect(viewer(page)).toHaveCount(0);
  await expectTab(page, "Images");
  await expect(page).toHaveURL(/\/browse\/civitai\/images\?sort=Most\+Reactions&period=Month$/);
  // A link from before Browse had addresses of its own.
  await page.goto("/images?civitai=models%3Fopen%3D7");
  const model = await modelDetails(page);
  await expect(model.getByText("Ink Wash", { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/browse\/civitai\/models\/7\?/);
});

test("One press moves between Civitai, Reddit and Studio, each kept as it was", async ({
  page,
}) => {
  const go = (source: "Civitai" | "Reddit") => pickFromMark(page, source);
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Videos");
  await go("Reddit");
  await expect(page).toHaveURL(/\/browse\/reddit\/hot$/);
  await expect(browser(page).getByRole("textbox", { name: "Search Civitai" })).toHaveCount(0);
  await go("Civitai");
  await expectTab(page, "Videos");
  await go("Reddit");
  await pickFromMark(page, "Studio");
  await expect(browser(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/images$/);
});

test("Civitai's listing sits under Studio's top bar and the gallery's toolbar, on every tab", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  for (const tab of ["Models", "Images", "Videos"]) {
    await showTab(page, tab);
    const card = browser(page).locator("[data-tile]").first();
    await expect(
      card
        .getByRole("button", { name: "Like", exact: true })
        .or(card.getByRole("button", { name: "Undo Like", exact: true })),
    ).toBeVisible();
    await expectCompact(page);
  }
});

test("A creator's listing names them in the places with their models' count, keeps the header compact, and one press leaves it", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  const panel = await openFilters(page);
  await panel.getByRole("textbox", { name: "Creator", exact: true }).fill("painter");
  await panel.getByRole("textbox", { name: "Creator", exact: true }).press("Enter");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expectCompact(page);
  await expect(places(page)).toHaveAccessibleName("Places: painter");
  // Civitai's own count of their models, and their page there among the place's actions.
  if (!isPhone(page)) await expect(places(page)).toContainText("12 models");
  await expect(await placeAction(page, "Open on Civitai")).toBeVisible();
  await page.keyboard.press("Escape");
  await showPlace(page, "All");
  await expect(page).not.toHaveURL(/creator=painter/);
});

test("A swipe up on a Civitai image shows its details, and a drag down closes them, then it", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Desktop shows Details as a panel");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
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
  await showTab(page, "Videos");
  const video = browser(page).locator("article[data-tile='media:10']");
  await video.getByRole("button", { name: "Play", exact: true }).click();
  await expect(video.locator("video")).toBeAttached();
  await expect(video.getByRole("button", { name: /^(Mute|Unmute)$/ })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Viewer", exact: true })).toHaveCount(0);
  await video.getByRole("button", { name: "Open in Viewer", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Viewer", exact: true })).toBeAttached();
});
