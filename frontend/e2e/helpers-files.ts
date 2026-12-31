// Administration › Files, over a listing the tests make up.
import type { Page } from "@playwright/test";

import { open } from "./fixtures";

/** Files over what studio-agent keeps beside Radiance, which these tests run without. */
export async function openFiles(page: Page, listing: object = {}) {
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
        modelDirs: ["/models"],
        ...listing,
      },
    }),
  );
  await open(page, "/administration/files");
}
