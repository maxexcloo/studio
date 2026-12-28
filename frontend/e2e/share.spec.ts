import { expect, isPhone, open, test, unique, upload } from "./fixtures";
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
  const originals: string[] = [];
  page.on("request", (r) => r.url().includes("size=clean") && originals.push(r.url()));
  await open(page, `/images/${seeded.uploads[0]}`);
  await viewerReady(page);
  // Only a menu that offers Share… fetches the file it shares.
  expect(originals).toEqual([]);
  // Phones keep Share… in the viewer's ⋯, taken by a tap.
  await action(page, "More").click();
  await expect.poll(() => originals.length).toBe(1);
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

test("Settings lists what is shared, and Revoke ends its link at once @shared", async ({
  page,
  request,
}) => {
  const title = unique("Shared Jetty");
  const id = await upload(request, "shared-jetty.png", [60, 120, 90]);
  expect((await request.patch(`/api/media/${id}`, { data: { title } })).ok()).toBe(true);
  const made = await request.post(`/api/plugins/shares/media/${id}`);
  const path = new URL(((await made.json()) as { url: string }).url).pathname;
  expect((await request.get(path)).status()).toBe(200);
  await open(page, "/settings/account");
  const row = page.getByRole("link", { name: title });
  await expect(row).toHaveAttribute("href", `/images/${id}`);
  await page.getByRole("button", { name: `Revoke ${title}`, exact: true }).click();
  await expect(row).toHaveCount(0);
  expect((await request.get(path)).status()).toBe(404);
});
