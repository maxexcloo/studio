import { expect, isPhone, open, test } from "./fixtures";
import { action, viewerAction, viewerReady } from "./helpers";

test("Download saves an upload under the name it came with @shared", async ({ page, seeded }) => {
  await open(page, `/images/${seeded.uploads[0]}`);
  await viewerReady(page);
  const saved = page.waitForEvent("download");
  await viewerAction(page, "Download");
  expect((await saved).suggestedFilename()).toBe("Coast.png");
});

test("Share on a phone hands the file to the share sheet", async ({ page, seeded }) => {
  test.skip(!isPhone(page), "Desktop copies and downloads instead.");
  // A stand-in share sheet records what it was given.
  await page.addInitScript(() => {
    Object.assign(navigator, {
      canShare: () => true,
      share: async ({ files }: { files: File[] }) => {
        (window as unknown as { shared: string[] }).shared = files.map(
          (file) => `${file.name} ${file.type} ${file.size > 0}`,
        );
      },
    });
  });
  await open(page, `/images/${seeded.uploads[0]}`);
  await viewerReady(page);
  // Phones keep Share… in the viewer's ⋯, taken by a tap.
  await action(page, "More").click();
  await page.getByRole("menuitem", { name: "Share…", exact: true }).tap();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { shared?: string[] }).shared))
    .toEqual(["Coast.png image/png true"]);
});

test("A share link opens its picture on a page of its own @shared", async ({
  page,
  request,
  seeded,
}) => {
  const made = await request.post(`/api/plugins/shares/media/${seeded.uploads[0]}`);
  expect(made.ok()).toBe(true);
  const { url } = (await made.json()) as { url: string };
  await open(page, `/share/${url.split("/").at(-1)}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("img")).toBeVisible();
});

test("A link that opens nothing says so on a page @shared", async ({ page }) => {
  const response = await page.goto("/share/unknown");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "This Link No Longer Works" })).toBeVisible();
});
