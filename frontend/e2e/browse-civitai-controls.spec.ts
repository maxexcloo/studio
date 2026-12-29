import { expect, isPhone, open, test } from "./fixtures";
import { openFilters, pickFilter } from "./helpers";
import {
  browser,
  civitaiPictures,
  civitaiViewer as viewer,
  expectCompact,
  expectTab,
  openModel,
  openSource,
  pickFromMark,
  pickSort,
  places,
  showPlace,
  showTab,
  sortButton,
} from "./helpers-browse";
import { civitaiMedia } from "./upstream";

// Civitai's controls: its sort, views, filters and chips, and the order of its actions.
test("One pick sets Civitai's sort and its time, which its button names, kept per kind of listing", async ({
  page,
}) => {
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  if (!isPhone(page)) {
    // Each ranked sort heads its times, with the sorts that take none after them.
    await sortButton(page).click();
    const rows = page.getByRole("menuitemradio");
    await expect(rows).toHaveCount(17);
    await expect(rows.first()).toHaveText("Today");
    await expect(rows.last()).toHaveText("Oldest");
    await page.keyboard.press("Escape");
  }
  const asked = page.waitForRequest(
    (r) => /\/civitai\/media\?/.test(r.url()) && /period=Week/.test(r.url()),
  );
  await pickSort(page, "Most Collected", "This Week");
  expect(new URL((await asked).url()).searchParams.get("sort")).toBe("Most Collected");
  await expect(page).toHaveURL(/\/images\?sort=Most\+Collected&period=Week$/);
  await expect(sortButton(page)).toHaveAccessibleName("Sort: Most Collected – This Week");
  // Models keep their own.
  await showTab(page, "Models");
  await expect(page).toHaveURL(/\/models\?sort=Highest\+Rated&period=AllTime$/);
  await showTab(page, "Images");
  await expect(page).toHaveURL(/\/images\?sort=Most\+Collected&period=Week$/);
});

test("A phone's toolbar is the gallery's: the place, Filters and search, then Sort, Select and View", async ({
  page,
}) => {
  test.skip(!isPhone(page), "Desktop's toolbar has the room for its gap");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await expectCompact(page);
  const x = async (name: string | RegExp) =>
    (await browser(page)
      .locator("header")
      .getByRole("button", { name, exact: true })
      .boundingBox())!.x;
  const order = [
    await x(/^Places: /),
    await x("Filters"),
    await x("Search Models"),
    await x(/^Sort: /),
    await x("Select"),
    await x("View"),
  ];
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test("Civitai's picker has one Models view; My Models' old address opens it narrowed to Installed", async ({
  page,
}) => {
  await civitaiPictures(page);
  await open(page, "/browse/civitai/mine");
  await expectTab(page, "Models");
  await expect(page).toHaveURL(/\/browse\/civitai\/models\?/);
  await expect(browser(page).getByText("My Models", { exact: true })).toHaveCount(0);
  // The stand-in's Studio has none installed, and its filter says so.
  await expect(browser(page).getByText("No Matches", { exact: true })).toBeVisible();
  const panel = await openFilters(page);
  await expect(panel.getByRole("radio", { name: "Installed", exact: true })).toBeChecked();
  await pickFilter(panel, "Status", "Any");
  await page.keyboard.press("Escape");
  await expect(browser(page).getByRole("link", { name: "Ink Wash", exact: true })).toBeVisible();
});

test("Back keeps its place before Civitai's places, so they never move as it comes into use", async ({
  page,
}) => {
  test.skip(isPhone(page), "A phone's narrow toolbar shows Back only once it leads somewhere");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const back = browser(page).getByRole("button", { name: "Back", exact: true });
  await expect(back).toBeDisabled();
  const next = places(page);
  const before = (await next.boundingBox())!.x;
  await showTab(page, "Images");
  await expect(back).toBeEnabled();
  expect((await next.boundingBox())!.x).toBe(before);
});

test("Back steps through Civitai's tabs and items before it leaves Browse", async ({ page }) => {
  test.skip(isPhone(page), "Desktop's history");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  const details = page.getByRole("complementary", { name: "Details", exact: true });
  await details.getByRole("link", { name: /^Ink Wash/ }).click();
  await expect(details.getByText("Ink Wash", { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/\/browse\/civitai\/models\/7\?/);
  await page.goBack();
  await expect(page).toHaveURL(/\/browse\/civitai\/images\/9\?/);
  await expect(viewer(page)).toBeAttached();
  await page.goBack();
  await expect(viewer(page)).toHaveCount(0);
  await expectTab(page, "Images");
  // Then the tab it came from, in the page too, and only then Studio.
  await browser(page).getByRole("button", { name: "Back", exact: true }).click();
  await expectTab(page, "Models");
  await showTab(page, "Images");
  await page.goBack();
  await expectTab(page, "Models");
  await expect(browser(page)).toBeVisible();
  await page.goBack();
  await expect(browser(page)).toBeHidden();
  await expect(page).toHaveURL(/\/images$/);
});

test("Civitai's chips leave out what its place names, and a removed Creator stays out of its field", async ({
  page,
}) => {
  test.skip(isPhone(page), "Desktop shows the chips beside Filters");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  const chips = browser(page).getByRole("button", { name: /^Remove / });
  // Nothing is chosen: the types and Installed are in Filters.
  await expect(chips).toHaveCount(0);
  await expectTab(page, "Models");
  const panel = await openFilters(page);
  await expect(panel.getByText("Hide Imported", { exact: true })).toBeVisible();
  await panel.getByText("LoRAs", { exact: true }).click();
  const creator = panel.getByRole("textbox", { name: "Creator", exact: true });
  await creator.fill("painter");
  await creator.press("Enter");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  // The place names the creator.
  await expect(places(page)).toHaveAccessibleName("Places: painter");
  await expect(chips).toHaveCount(1);
  await browser(page).getByRole("button", { name: "Reset Filters", exact: true }).click();
  await expect(chips).toHaveCount(0);
  await expect(places(page)).toHaveAccessibleName("Places: painter");
  // On top of another place, it is a filter like the rest.
  await showPlace(page, "Following");
  await openFilters(page);
  await creator.fill("painter");
  await creator.press("Enter");
  await page.keyboard.press("Escape");
  await browser(page).getByRole("button", { name: "Remove By painter", exact: true }).click();
  await expect(chips).toHaveCount(0);
  // Leaving the emptied field never puts the filter back.
  await openFilters(page);
  await expect(creator).toHaveValue("");
  await creator.focus();
  await creator.blur();
  await page.keyboard.press("Escape");
  await expect(chips).toHaveCount(0);
});

test("More Videos lists a model's videos, the model a row of the places", async ({ page }) => {
  await openModel(page);
  if (isPhone(page)) await page.keyboard.press("Escape");
  const bar = page.locator("[data-chrome]").getByRole("toolbar");
  if (isPhone(page)) {
    // A phone's bar keeps to one line, its listings in ⋯.
    expect((await bar.boundingBox())!.height).toBeLessThan(60);
    await bar.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "More Videos", exact: true }).click();
  } else await bar.getByRole("button", { name: "More Videos", exact: true }).click();
  await expect(viewer(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/browse\/civitai\/videos\?/);
  // The place names the model, and its menu shows it chosen; All leaves it.
  await expect(places(page)).toHaveAccessibleName(/^Places: Ink Wash/);
  await places(page).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitemradio", { name: /^Ink Wash/ })).toBeChecked();
  await page.keyboard.press("Escape");
  // Its ranked sorts cover all time until one is chosen, which stays its own.
  await expect(sortButton(page)).toHaveAccessibleName("Sort: Most Reactions – All Time");
  await pickSort(page, "Most Reactions", "This Week");
  await expect(page).toHaveURL(/period=Week/);
  await places(page).click();
  await menu.getByRole("menuitemradio", { name: "All", exact: true }).click();
  await expect(page).not.toHaveURL(/period=Week/);
  await expect(places(page)).toHaveAccessibleName("Places: All");
});

test("A Civitai image's viewer and menu list the same actions in one order", async ({ page }) => {
  test.skip(isPhone(page), "A right-click opens the menu");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  const tile = browser(page).getByRole("link", { name: "Image by painter", exact: true }).first();
  await tile.click({ button: "right" });
  const rows = (await page.getByRole("menu").getByRole("menuitem").allTextContents())
    // Another test may have liked it.
    .map((n) => n.trim().replace(/^Undo /, ""))
    .filter(Boolean);
  // Another test may have imported it.
  const imported = rows.includes("Show in Gallery") ? "Show in Gallery" : "Import";
  // Or saved a character.
  const character = rows.includes("Character") ? "Character" : "New Character…";
  // Select, making from it A–Z, rating, keeping it, then its creator and page.
  expect(rows).toEqual([
    "Select",
    "Open in New Tab",
    "Animate",
    "Edit",
    "Recreate",
    "Use Prompt",
    "Like",
    "Dislike",
    "Add to Collection",
    "Add to Dream Project",
    character,
    "Continue in Iterate",
    imported,
    "Hide painter",
    "Follow painter",
    "More from painter",
    "Open on Civitai",
  ]);
  await page.keyboard.press("Escape");
  await tile.click();
  await expect(viewer(page)).toBeAttached();
  const bar = await page
    .locator("[data-chrome]")
    .getByRole("toolbar")
    .getByRole("button")
    .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") || el.textContent!.trim()));
  // The bar's first part A–Z, so Animate leads.
  expect(bar.slice(0, 4)).toEqual(
    ["Animate", "Edit", imported, "Recreate"].toSorted((a, b) => a.localeCompare(b)),
  );
  expect(bar.slice(4).map((n) => n!.replace(/^Undo /, ""))).toEqual(["Like", "Dislike", "More"]);
  await page.locator("[data-chrome]").getByRole("button", { name: "More", exact: true }).click();
  expect(
    (await page.getByRole("menu").getByRole("menuitem").allTextContents()).map((n) => n.trim()),
  ).toEqual([
    "Add to Collection",
    "Add to Dream Project",
    character,
    "Continue in Iterate",
    "Use Prompt",
    "Hide painter",
    "Follow painter",
    "More from painter",
    "Open on Civitai",
  ]);
});

test("Zoom leads the controls, then Sort, Select and View, and a grid's tiles carry captions", async ({
  page,
}) => {
  test.skip(isPhone(page), "Desktop's toolbar");
  await civitaiPictures(page);
  await openSource(page, "Civitai");
  await browser(page).getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Grid", exact: true }).click();
  await browser(page).getByRole("button", { name: "View", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /^Captions/ })).toContainText("Always");
  await page.keyboard.press("Escape");
  const x = async (role: "button" | "slider", name: string | RegExp) =>
    (await browser(page).locator("header").getByRole(role, { name, exact: true }).boundingBox())!.x;
  const order = [
    await x("slider", "Zoom"),
    await x("button", /^Sort: /),
    await x("button", "Select"),
    await x("button", "View"),
  ];
  expect(order).toEqual([...order].sort((a, b) => a - b));
  // The caption lies over the picture: the name, its type at the end.
  const tile = browser(page).locator("[data-tile]").filter({ hasText: "Ink Wash" }).first();
  await expect(tile.getByText("LoRA", { exact: true })).toBeVisible();
});

test("A Civitai model's menu lists what its viewer's bar does, and reads the sample when one is chosen", async ({
  page,
}) => {
  test.skip(isPhone(page), "A right-click opens the menu");
  await openSource(page, "Civitai");
  await browser(page)
    .getByRole("link", { name: "Ink Wash", exact: true })
    .click({ button: "right" });
  const names = (await page.getByRole("menu").getByRole("menuitem").allTextContents())
    .map((name) => name.trim().replace(/^Undo /, ""))
    // The main action and Use Prompt are there only where the account and the sample allow them.
    .filter(
      (name) => name && !/^(Install|Update|Show in Library|Use in Composer|Use Prompt)$/.test(name),
    );
  expect(names).toEqual([
    "Select",
    "Open in New Tab",
    "Recreate",
    "More Images",
    "More Videos",
    "Like",
    "Dislike",
    "Add to Collection",
    "Add to Dream Project",
    "Save Model",
    "Import",
    "Hide painter",
    "Follow painter",
    "More from painter",
    "Open on Civitai",
  ]);
  const sample = page.waitForRequest(/\/api\/plugins\/civitai\/media\?ids=/);
  await page.getByRole("menuitem", { name: "Recreate", exact: true }).click();
  await sample;
});

test("A Civitai model's viewer steps through its previews, by arrow and thumbnail", async ({
  page,
}) => {
  await civitaiPictures(page);
  await page.route("**/api/plugins/civitai/models/7", async (route) => {
    const res = await route.fetch();
    const model = await res.json();
    const version = model.modelVersions[0];
    version.images = [0, 1, 2].map((n) => ({
      ...version.images[0],
      ...(n && { url: `${civitaiMedia}/preview-${n}.png` }),
    }));
    await route.fulfill({ response: res, json: model });
  });
  await openSource(page, "Civitai");
  await browser(page).getByRole("link", { name: "Ink Wash", exact: true }).click();
  const thumb = (n: number) => page.getByRole("button", { name: `Preview ${n}`, exact: true });
  await expect(thumb(3)).toBeVisible();
  if (!isPhone(page)) {
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(thumb(2)).toHaveAttribute("aria-current", "true");
  }
  await thumb(3).click();
  await expect(thumb(3)).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("status", { name: "Current Result" })).toHaveText("3 / 3");
});

test("Civitai's viewer closes with × back to its listing, and the mark leads back to Studio", async ({
  page,
}) => {
  await civitaiPictures(page);
  await open(page, "/images");
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  await expect(viewer(page)).toBeAttached();
  if (isPhone(page)) {
    await expect(
      page.locator("[data-chrome]").getByRole("button", { name: "Close", exact: true }),
    ).toHaveCount(0);
    await page.goBack();
  } else {
    await page.locator("[data-chrome]").getByRole("button", { name: "Close", exact: true }).click();
  }
  await expect(viewer(page)).toHaveCount(0);
  await expect(browser(page).getByRole("link", { name: "Image by painter" }).first()).toBeVisible();
  await pickFromMark(page, "Studio");
  await expect(page).toHaveURL(/\/images$/);
});
