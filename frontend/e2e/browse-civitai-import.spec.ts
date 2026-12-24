import { expect, test, upload } from "./fixtures";
import { browser, civitaiPictures, importSelected, openSource, showTab } from "./helpers-browse";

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
  const bar = page.locator("[data-chrome]").getByRole("toolbar");
  await bar.getByRole("button", { name: "Import All", exact: true }).click();
  await expect(page.getByText("Imported 2 to Images")).toBeVisible();
  expect(imports).toBe(2);
  await expect(bar.getByRole("button", { name: "Show Run", exact: true })).toBeVisible();
});

test("A Civitai image's Whole Post lists its post's images together, kept in the address", async ({
  page,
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
  const bar = page.locator("[data-chrome]").getByRole("toolbar");
  await expect(bar.getByRole("button", { name: "Import All", exact: true })).toBeVisible();
  await bar.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Go To", exact: true }).click();
  await page.getByRole("menuitem", { name: "Whole Post", exact: true }).click();
  await expect(page).toHaveURL(/post=5/);
  await page.keyboard.press("Escape");
  await expect(
    browser(page).getByRole("button", { name: "Places: painter's Post", exact: true }),
  ).toBeVisible();
  await expect(
    browser(page).getByRole("link", { name: "Image by painter", exact: true }),
  ).toHaveCount(2);
});
