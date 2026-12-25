import type { Page } from "@playwright/test";

import { expect, open, test } from "./fixtures";
import { pick } from "./helpers";

/** Files over what studio-agent keeps beside Radiance, which these tests run without. */
async function openFiles(page: Page) {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
  await page.route("**/api/library/fleet", (route) =>
    route.fulfill({
      json: {
        version: "1",
        models: [{ name: "harbour", model: "/models/harbour-00.rad", tp: 1, aliases: ["quay"] }],
      },
    }),
  );
  await page.route("**/api/library/files", (route) =>
    route.fulfill({
      json: {
        files: Array.from({ length: 30 }, (_, i) => ({
          directory: "models",
          name: `harbour-${String(i).padStart(2, "0")}.rad`,
          path: `/models/harbour-${String(i).padStart(2, "0")}.rad`,
          size: 40e9,
          modified: Date.now(),
          orphaned: i > 0,
        })),
        downloads: [],
        disks: [{ directories: ["models"], free: 1 << 30, total: 2 ** 31 }],
      },
    }),
  );
  await open(page, "/administration/files");
}

test("Edit Radiance opens the entry that loads a file, leaving Files behind it @shared", async ({
  page,
}) => {
  await openFiles(page);
  await page.getByRole("button", { name: "More for harbour-00.rad", exact: true }).click();
  await pick(page, "Edit Radiance…");
  const dialog = page.getByRole("dialog", { name: "Edit Radiance", exact: true });
  await expect(dialog.getByLabel("Aliases")).toHaveValue("quay");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("harbour-00.rad", { exact: true })).toBeVisible();
});

test("The disk's space stays at the foot of Files as its list scrolls", async ({ page }) => {
  await openFiles(page);
  const disk = page.getByRole("region", { name: "Disk", exact: true });
  await expect(disk).toBeInViewport({ ratio: 0.9 });
  await page.getByText("harbour-29.rad", { exact: true }).scrollIntoViewIfNeeded();
  await expect(disk).toBeInViewport({ ratio: 0.9 });
  // Nothing shows between it and the pane's edge.
  const edge = () =>
    disk.evaluate((el) => {
      const pane = el.closest<HTMLElement>(".pane")!;
      const foot = Math.min(pane.getBoundingClientRect().bottom, innerHeight);
      return Math.round(foot - el.getBoundingClientRect().bottom);
    });
  await expect.poll(edge).toBe(0);
});
