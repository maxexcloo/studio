import { expect, test } from "./fixtures";
import { openActivity } from "./helpers";

const download = (name: string, more: object) => ({
  id: name,
  url: `https://huggingface.co/org/repo/resolve/main/${name}`,
  directory: "loras",
  name,
  path: `/loras/${name}`,
  state: "downloading",
  received: 800e6,
  total: 2000e6,
  verified: false,
  started: 1,
  ...more,
});

// Downloads come from studio-agent, which these tests run without.
test.beforeEach(async ({ page }) => {
  await page.route("**/api/settings/deployment", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), agent: true } });
  });
});

test("A download shows its name, speed and time left, Reconnecting, and a refused file's page", async ({
  page,
}) => {
  await page.route("**/api/library/downloads", (route) =>
    route.fulfill({
      json: {
        downloads: [
          download("harbour-ink.safetensors", { rate: 10e6 }),
          download("harbour-fog.safetensors", { reconnecting: true, title: "Harbour Fog" }),
          download("harbour-gated.safetensors", {
            state: "failed",
            error: "the source refused access",
            page: "https://huggingface.co/org/repo",
          }),
        ],
      },
    }),
  );
  const queue = await openActivity(page);
  await expect(
    queue.getByText("800.0 MB of 2.0 GB · 10.0 MB/s · About 2 min Left · LoRAs", { exact: true }),
  ).toBeVisible();
  await expect(queue.getByText("harbour-ink", { exact: true })).toBeVisible();
  await expect(queue.getByText("Reconnecting", { exact: true })).toBeVisible();
  // A download goes by what its source or Library record calls it, once known.
  await expect(queue.getByText("Harbour Fog", { exact: true })).toBeVisible();
  await expect(queue.getByRole("link", { name: "Open Source Page", exact: true })).toHaveAttribute(
    "href",
    "https://huggingface.co/org/repo",
  );
});

test("Clear Finished clears the finished downloads alone", async ({ page }) => {
  let downloads = [
    download("harbour-ink", { state: "done", received: 33.1e6, total: 33.1e6 }),
    download("harbour-fog", { state: "done", received: 33.1e6, total: 33.1e6 }),
    download("harbour-mist", { state: "cancelled", received: 33.1e6, total: 33.1e6 }),
    download("harbour-gated", { state: "failed", received: 33.1e6, total: 33.1e6 }),
  ];
  await page.route("**/api/library/downloads", (route) => route.fulfill({ json: { downloads } }));
  await page.route("**/api/library/downloads/*", (route) => {
    downloads = downloads.filter((d) => !route.request().url().endsWith(`/${d.id}`));
    return route.fulfill({ status: 204 });
  });
  const queue = await openActivity(page);
  await expect(queue.getByText("33.1 MB · LoRAs", { exact: true })).toHaveCount(2);
  await queue.getByRole("button", { name: "Clear Finished", exact: true }).click();
  await expect(queue.getByText("33.1 MB · LoRAs", { exact: true })).toHaveCount(0);
  await expect(queue.getByText("harbour-mist", { exact: true })).toBeVisible();
  await expect(queue.getByText("harbour-gated", { exact: true })).toBeVisible();
  await expect(queue.getByRole("button", { name: "Clear Finished", exact: true })).toHaveCount(0);
});
