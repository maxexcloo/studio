import { chooseView, expect, generate, solidPng, test, tile, unique, upload } from "./fixtures";

test("Upload Files adds each file to Uploads and reports skipped ones", async ({ page }) => {
  const first = `${unique("harbour")}.png`;
  const second = `${unique("jetty")}.png`;
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Upload Files…", exact: true }).click();
  await (
    await chooser
  ).setFiles([
    { name: first, mimeType: "image/png", buffer: solidPng(4, 4, [40, 90, 140]) },
    { name: second, mimeType: "image/png", buffer: solidPng(4, 4, [40, 90, 140]) },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not media") },
  ]);
  await expect(page.getByText("Uploaded 2 files to Uploads. 1 other file skipped.")).toBeVisible();
  await chooseView(page, "Uploads");
  await expect(tile(page, first)).toBeVisible();
  await expect(tile(page, second)).toBeVisible();
});

test("Uploads shows uploads and shares without generations @shared", async ({ page, request }) => {
  const name = `${unique("uploaded")}.png`;
  const shared = `${unique("shared")}.png`;
  const prompt = unique("A generated gate");
  await upload(request, name, [90, 120, 150]);
  const share = await request.post("/share", {
    maxRedirects: 0,
    multipart: {
      file: { buffer: solidPng(4, 4, [91, 33, 170]), mimeType: "image/png", name: shared },
    },
  });
  expect(share.status()).toBe(303);
  await generate(request, { prompt });
  await page.goto("/images");
  await expect(tile(page, prompt)).toBeVisible();
  await expect(tile(page, shared)).toBeHidden();
  await chooseView(page, "Uploads");
  await expect(tile(page, name)).toHaveAccessibleDescription("Upload");
  await expect(tile(page, shared)).toHaveAccessibleDescription("Share");
  await expect(tile(page, prompt)).toBeHidden();
});

test("Import From URL reports a link Studio can't import", async ({ page }) => {
  await page.goto("/images");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByRole("menuitem", { name: "From URL…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import From URL", exact: true });
  await dialog
    .getByRole("textbox", { name: "Link", exact: true })
    .fill("http://127.0.0.1:9/missing.png");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog).toBeVisible();
});

test("Uploads stay out of Gallery, whose menu count matches the toolbar @shared", async ({
  page,
  request,
}) => {
  const word = unique("kept").split(" ")[1]!;
  const name = `${word}.png`;
  await upload(request, name, [150, 90, 60]);
  await page.goto("/images");
  const search = page.getByRole("textbox", { name: "Search Gallery", exact: true });
  await search.fill(word);
  await expect(page.getByText("No matches.", { exact: true })).toBeVisible();
  await search.fill("");
  // Other specs add items meanwhile, so the two counts are read together until they agree.
  await expect(async () => {
    const toolbar = await page.getByText(/^[\d,]+ Images$/).textContent();
    await page.getByRole("button", { name: "Gallery View", exact: true }).click();
    const menu = page.getByRole("menuitem", { name: /^Gallery/ });
    await expect(menu).toHaveText(/\d/);
    const counted = (await menu.textContent())?.replace(/\D/g, "");
    await page.keyboard.press("Escape");
    expect(counted).toBe(toolbar?.replace(/\D/g, ""));
  }).toPass();
  await chooseView(page, "Uploads");
  await search.fill(word);
  await expect(tile(page, name)).toBeVisible();
});

test("Uploads and Trash have their own address, which Back leaves @shared", async ({ page }) => {
  const view = page.getByRole("button", { name: "Gallery View", exact: true });
  await page.goto("/images");
  await chooseView(page, "Uploads");
  await expect(page).toHaveURL(/\/images\/uploads$/);
  await page.reload();
  await expect(view).toHaveText("Uploads");
  await page.goBack();
  await expect(page).toHaveURL(/\/images$/);
  await expect(view).toHaveText("Gallery");
  await chooseView(page, "Trash");
  await expect(page).toHaveURL(/\/images\/trash$/);
  // The Images tab opens on Gallery, whichever view was showing.
  await page.getByRole("link", { name: "Images", exact: true }).click();
  await expect(page).toHaveURL(/\/images$/);
  await expect(view).toHaveText("Gallery");
});
