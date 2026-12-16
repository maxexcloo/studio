import { expect, open, test, unique } from "./fixtures";
import { searchGallery } from "./helpers";

test("An empty gallery search centres its line both ways in the gallery", async ({ page }) => {
  await open(page, "/images");
  await searchGallery(page, unique("Nothing matches this lighthouse"));
  const line = page.getByText("No images match.", { exact: true });
  await expect(line).toBeVisible();
  const area = page.getByRole("region", { name: "Images", exact: true });
  // How far the line's centre is from the visible part of the gallery's: under 1 is within 5% across and 15% down.
  const offset = async () => {
    const a = (await area.boundingBox())!,
      b = (await line.boundingBox())!;
    const top = Math.max(a.y, 0),
      bottom = Math.min(a.y + a.height, page.viewportSize()!.height);
    return Math.max(
      Math.abs(b.x + b.width / 2 - (a.x + a.width / 2)) / a.width / 0.05,
      Math.abs(b.y + b.height / 2 - (top + bottom) / 2) / (bottom - top) / 0.15,
    );
  };
  // The gallery keeps room at its foot for the composer, so the line sits a little above the middle.
  await expect.poll(offset).toBeLessThan(1);
});
