import { expect, generate, isPhone, open, test, unique } from "./fixtures";
import { closeViewer, pick, searchFor, searchGallery, tile, viewerReady } from "./helpers";

test("Delete on a selection moves it to Trash @shared", async ({ page, request }) => {
  test.skip(isPhone(page), "Phones have no keyboard");
  const [media] = (await generate(request, { prompt: unique("A deleted dune") })).results;
  await open(page, "/images");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await tile(page, media!).click();
  await page.keyboard.press("Delete");
  await page
    .getByRole("dialog", { name: "Move to Trash", exact: true })
    .getByRole("button", { name: "Move to Trash", exact: true })
    .click();
  await expect(tile(page, media!)).toBeHidden();
});

test("A tile tap opens the viewer without waiting for a second tap @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A tapped reef");
  const [media] = (await generate(request, { prompt })).results;
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  // Timers stop here, so a tap that waited for a second tap would never open the viewer.
  await page.clock.install();
  await tile(page, media!).click();
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
});

test("Back after closing the viewer leaves the page it opened over @shared", async ({
  page,
  request,
}) => {
  const [media] = (await generate(request, { prompt: unique("A closed cove") })).results;
  await open(page, "/videos");
  await page.getByRole("tab", { name: "Images", exact: true }).click();
  await tile(page, media!).click();
  await viewerReady(page);
  await closeViewer(page);
  await page.goBack();
  await expect(page).toHaveURL(/\/videos$/);
});

test("A single-choice menu closes on pick @shared", async ({ page, request }) => {
  await generate(request, { prompt: unique("A quiet pond") });
  await open(page, "/images");
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await pick(page, "Oldest");
  await expect(page.getByRole("menu")).toBeHidden();
});

test("The gallery scrolls to follow the viewer, so closing lands on the item @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A followed ridge");
  // A request makes at most four images.
  const jobs = await Promise.all(
    Array.from({ length: 8 }, () => generate(request, { prompt, count: 4 })),
  );
  const ids = jobs.flatMap((j) => j.results.map(String));
  await open(page, "/images");
  await searchGallery(page, prompt);
  // Other specs' newer items lead the grid until the search applies.
  const first = page.locator('[role="button"][data-id]').first();
  await expect.poll(async () => ids.includes((await first.getAttribute("data-id"))!)).toBe(true);
  await first.click();
  await viewerReady(page);
  for (let i = 0; i < 28; i++) {
    const url = page.url();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => page.url()).not.toBe(url);
  }
  const id = Number(new URL(page.url()).pathname.split("/").at(-1));
  await closeViewer(page);
  await expect(tile(page, id)).toBeInViewport();
});
