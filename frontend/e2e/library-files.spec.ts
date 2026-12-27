import type { Page } from "@playwright/test";

import { expect, open, test } from "./fixtures";
import { pick } from "./helpers";

/** Files over what studio-agent keeps beside Radiance, which these tests run without. */
async function openFiles(page: Page, listing: object = {}) {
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

test("A model shows its disk and moves to another, and a download picks one @shared", async ({
  page,
}) => {
  const model = (dir: string, name: string) => ({
    directory: "models",
    modelDir: dir,
    name,
    path: `${dir}/${name}`,
    size: 40e9,
    modified: Date.now(),
    orphaned: false,
  });
  await openFiles(page, {
    files: [model("/models", "harbour-00.rad"), model("/models-fast", "quay.rad")],
    disks: [
      { directories: ["models"], modelDirs: ["/models"], free: 1 << 30, total: 2 ** 31 },
      { directories: ["models"], modelDirs: ["/models-fast"], free: 1 << 29, total: 2 ** 30 },
    ],
    modelDirs: ["/models", "/models-fast"],
  });
  let moved: unknown;
  await page.route("**/api/library/moves", (route) => {
    moved = route.request().postDataJSON();
    return route.fulfill({
      status: 202,
      json: {
        id: "move",
        url: "",
        directory: "models",
        modelDir: "/models-fast",
        from: "/models",
        name: "harbour-00.rad",
        path: "/models-fast/harbour-00.rad",
        state: "queued",
        received: 0,
        started: Date.now(),
        verified: false,
      },
    });
  });
  const disk = page.getByRole("region", { name: "Disk", exact: true });
  await expect(disk.getByText("/models", { exact: true })).toBeVisible();
  await expect(disk.getByText("/models-fast", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "More for harbour-00.rad", exact: true }).click();
  await pick(page, "Move to /models-fast");
  await expect
    .poll(() => moved)
    .toEqual({ name: "harbour-00.rad", from: "/models", to: "/models-fast" });

  let asked: unknown;
  await page.route("**/api/library/install", (route) => {
    asked = route.request().postDataJSON();
    return route.fulfill({ status: 422, json: { error: "Not here" } });
  });
  await page.getByRole("button", { name: "New File", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New File", exact: true });
  await expect(dialog.getByText("Disk", { exact: true })).toBeHidden();
  await dialog.getByRole("button", { name: /Folder/ }).click();
  await page.getByRole("option", { name: "Models", exact: true }).click();
  await dialog.getByRole("button", { name: /Disk/ }).click();
  await page.getByRole("option", { name: /^\/models-fast/ }).click();
  const link = "https://huggingface.co/org/repo/resolve/main/new.rad";
  await dialog.getByLabel("Link or Search").fill(link);
  await dialog.getByRole("button", { name: "Install", exact: true }).click();
  await expect.poll(() => asked).toEqual({ link, kind: "model", modelDir: "/models-fast" });
});
