import { expect, open, test, unique } from "./fixtures";
import { searchGallery } from "./helpers";

test("An empty gallery search centres its line both ways in the gallery", async ({ page }) => {
  await open(page, "/images");
  await searchGallery(page, unique("Nothing matches this lighthouse"));
  const line = page.getByText("No matches.", { exact: true });
  await expect(line).toBeVisible();
  const area = (await page.getByRole("region", { name: "Images", exact: true }).boundingBox())!;
  const box = (await line.boundingBox())!;
  const centre = (b: typeof box) => [b.x + b.width / 2, b.y + b.height / 2];
  const [ax, ay] = centre(area),
    [bx, by] = centre(box);
  expect(Math.abs(bx - ax)).toBeLessThan(area.width * 0.05);
  // The gallery keeps room at its foot for the composer, so the line sits a little above the middle.
  expect(Math.abs(by - ay)).toBeLessThan(area.height * 0.15);
});
