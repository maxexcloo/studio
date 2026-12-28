import { expect, isPhone, test, unique, upload } from "./fixtures";
import { pickNewCharacter } from "./helpers";
import {
  browser,
  civitaiPictures,
  civitaiViewer,
  importSelected,
  openSource,
  showTab,
} from "./helpers-browse";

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
  await showTab(page, "Images");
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

test("A Civitai post of several imports as one run from Import All, which then shows the run", async ({
  page,
  request,
}) => {
  await civitaiPictures(page);
  const id = await upload(request, "civitai-post.png", [40, 90, 160]);
  const imported = await (await request.get(`/api/media/${id}`)).json();
  let imports = 0;
  await page.route("**/api/plugins/civitai/media/*/import", (route) => {
    imports++;
    return route.fulfill({ json: imported });
  });
  // Civitai's images, each in post 5, which holds both.
  let post: unknown[] = [];
  await page.route("**/api/plugins/civitai/media?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("postId"))
      return route.fulfill({ json: { items: post, hasNext: false, nextCursor: "" } });
    const page = await (await route.fetch()).json();
    page.items = (page.items ?? []).map((m: object) => ({ ...m, postId: 5 }));
    if (page.items.length > 1) post = page.items;
    return route.fulfill({ json: page });
  });
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  // Opening an image from a multi-item post opens its post as a set with a thumbnail strip.
  await expect(page.getByRole("button", { name: "Preview 1", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview 2", exact: true })).toBeVisible();
  const bar = page.locator("[data-chrome]").getByRole("toolbar");
  await bar.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "Import All", exact: true }).click();
  await expect(page.getByText("Imported 2 to Images")).toBeVisible();
  expect(imports).toBe(2);
  await expect(bar.getByRole("button", { name: "Show Run", exact: true })).toBeVisible();
});

test("A Civitai image's Whole Post lists its post's images together, kept in the address", async ({
  page,
  browserName,
}) => {
  await civitaiPictures(page);
  // Civitai's images, each in post 5, which holds both.
  let post: unknown[] = [];
  await page.route("**/api/plugins/civitai/media?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("postId"))
      return route.fulfill({ json: { items: post, hasNext: false, nextCursor: "" } });
    const page = await (await route.fetch()).json();
    page.items = (page.items ?? []).map((m: object) => ({ ...m, postId: 5 }));
    if (page.items.length > 1) post = page.items;
    return route.fulfill({ json: page });
  });
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page).getByRole("link", { name: "Image by painter", exact: true }).first().click();
  // Opening an image from a multi-item post opens its post as a set with a thumbnail strip.
  await expect(page.getByRole("button", { name: "Preview 1", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview 2", exact: true })).toBeVisible();
  const bar = page.locator("[data-chrome]").getByRole("toolbar");
  await expect(bar.getByRole("button", { name: "Import", exact: true })).toBeVisible();
  await bar.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Whole Post", exact: true }).click();
  await expect(page).toHaveURL(/post=5/);
  await expect(civitaiViewer(page)).toHaveCount(0);
  await expect(
    browser(page).getByRole("button", { name: "Places: painter's Post", exact: true }),
  ).toBeVisible();
  await expect(
    browser(page).getByRole("link", { name: "Image by painter", exact: true }),
  ).toHaveCount(2);
  // An iPhone keeps no history of its own to step back through.
  if (isPhone(page) && browserName === "webkit") return;
  // One Back returns to the image it was opened from.
  await page.goBack();
  await expect(civitaiViewer(page)).toBeAttached();
  await expect(page).not.toHaveURL(/post=5/);
});

test("A Civitai image starts a character once it has imported, without leaving Browse", async ({
  page,
  request,
}) => {
  await civitaiPictures(page);
  await request.post("/api/characters", {
    data: { name: unique("Saved"), appearance: "a painter" },
  });
  const id = await upload(request, "civitai-person.png", [60, 90, 120]);
  const imported = await (await request.get(`/api/media/${id}`)).json();
  await page.route("**/api/plugins/civitai/media/*/import", (route) =>
    route.fulfill({ json: imported }),
  );
  await openSource(page, "Civitai");
  await showTab(page, "Images");
  await browser(page)
    .getByRole("link", { name: "Image by painter", exact: true })
    .first()
    .click({ button: "right" });
  await pickNewCharacter(page);
  const wizard = page.getByRole("dialog", { name: "New Character", exact: true });
  await expect(wizard.locator(`img[src*="/${id}/"]`)).toBeVisible();
  await wizard.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(wizard).toBeHidden();
  await expect(browser(page)).toBeAttached();
});
