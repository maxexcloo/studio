import { expect, isPhone, test, viewer } from "./fixtures";

test("Download saves an upload under the name it came with @shared", async ({ page, seeded }) => {
  await page.goto(`/images/${seeded.uploads[0]}`);
  await viewer(page).getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Download", exact: true })).toHaveAttribute(
    "download",
    "Coast.png",
  );
});

test("Share on a phone hands the file to the share sheet", async ({ page, seeded }) => {
  test.skip(!isPhone(page), "Desktop shares through its menu's copies and Download.");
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
  await page.goto(`/images/${seeded.uploads[0]}`);
  await viewer(page).getByRole("button", { name: "Share", exact: true }).click();
  const share = page.getByRole("menuitem", { name: "Share", exact: true });
  await expect(share).toBeEnabled();
  await share.click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { shared?: string[] }).shared))
    .toEqual(["Coast.png image/png true"]);
});
