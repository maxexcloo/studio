import { expect, generate, isPhone, open, ownAppearance, test, unique } from "./fixtures";
import { viewerAction, viewerReady } from "./helpers";

test("A sort choice closes its menu @shared", async ({ page }) => {
  await open(page, "/administration/models");
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Name Z–A", exact: true }).click();
  await expect(page.getByRole("menu")).toBeHidden();
});

test("A toggle keeps its menu open @shared", async ({ page, request }) => {
  const [id] = (await generate(request, { prompt: unique("A lantern on a jetty") })).results;
  await open(page, `/images/${id}`);
  await viewerReady(page);
  await viewerAction(page, "Animate");
  const review = page.getByRole("menuitemcheckbox", { name: "Check Prompt First", exact: true });
  const was = await review.getAttribute("aria-checked");
  await review.click();
  await expect(review).not.toHaveAttribute("aria-checked", was!);
  // Turned back, as Check Prompt is the account's.
  await review.click();
  await expect(review).toHaveAttribute("aria-checked", was!);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
});

test("A colour scheme or theme previews with the account menu still open @shared", async ({
  page,
}) => {
  await ownAppearance(page);
  await open(page, "/images");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  const choice = (name: string) => page.getByRole("menuitemradio", { name, exact: true });
  await page.getByRole("menuitem", { name: "Colour Scheme" }).click();
  await choice("Dark").click();
  await expect(choice("Dark")).toBeChecked();
  await page.getByRole("menuitem", { name: "Theme" }).click();
  await choice("Bloom").click();
  await expect(choice("Bloom")).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-preset", "bloom");
});

test("A phone submenu's heading and Back stay in view while its rows scroll", async ({
  page,
  request,
}) => {
  test.skip(!isPhone(page), "Phones drill into submenus");
  const list = Array.from({ length: 20 }, (_, i) => ({
    id: `col-${i}`,
    name: `Collection ${String(i + 1).padStart(2, "0")}`,
    count: i,
  }));
  await page.route("**/api/gallery/collections", (route) => route.fulfill({ json: list }));
  const [id] = (await generate(request, { prompt: unique("A tall menu cove") })).results;
  await open(page, `/images/${id}`);
  await viewerReady(page);
  await viewerAction(page, "More");
  await page.getByRole("menuitem", { name: "Add to Collection", exact: true }).tap();
  const up = page.getByRole("menu").getByRole("button", { name: "Back", exact: true });
  await expect(up).toBeVisible();
  await expect(page.getByRole("menuitemcheckbox", { name: /^Collection 01/ })).toBeVisible();
  const menu = up.locator("xpath=ancestor::*[@role='menu'][1]");
  const before = (await up.boundingBox())!.y;
  const scrolled = await menu.evaluate((el) => {
    const scroller = Array.from(el.children).find((c) => c.scrollHeight > c.clientHeight);
    if (!scroller) return 0;
    scroller.scrollTop = scroller.scrollHeight;
    return scroller.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);
  expect(Math.abs((await up.boundingBox())!.y - before)).toBeLessThan(1);
});

test("A list a click opens rings no row, and one a key opens rings its row @shared", async ({
  page,
}) => {
  await open(page, "/settings");
  await page.locator("[aria-haspopup=listbox]").first().click();
  const row = page.locator("[role=option]:focus");
  await expect(row).toHaveCSS("box-shadow", "none");
  await page.keyboard.press("Escape");
  await expect(row).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(row).not.toHaveCSS("box-shadow", "none");
});

test.describe("with motion", () => {
  test.use({ reducedMotion: "no-preference" });

  test("A press while a menu fades out reaches what it lands on @shared", async ({ page }) => {
    await open(page, "/images");
    // Long enough for the press to land amid the fade every time.
    await page.addStyleTag({
      content: ".popover[data-closed] { animation-duration: 3s !important }",
    });
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.locator(".popover[data-closed]")).toBeAttached();
    await expect(page).toHaveURL(/\/images$/);
  });
});
