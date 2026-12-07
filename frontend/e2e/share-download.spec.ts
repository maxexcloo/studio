import { expect, test, viewer } from "./fixtures";

test("Download saves an upload under the name it came with @shared", async ({ page, seeded }) => {
  await page.goto(`/images/${seeded.uploads[0]}`);
  await viewer(page).getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Download", exact: true })).toHaveAttribute(
    "download",
    "Coast.png",
  );
});
