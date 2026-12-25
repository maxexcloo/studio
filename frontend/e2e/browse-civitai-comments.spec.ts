import { expect, test } from "./fixtures";
import { openModel } from "./helpers-browse";

// Civitai's comments, read-only under their heading at the end of Details.
const comment = (author: string, body: string, depth = 0, likes?: number) => ({
  author,
  body,
  created: Date.UTC(2026, 10, 2) / 1000,
  depth,
  likes,
});

test("A Civitai model's Details end with its comments, a page at a time", async ({
  page,
}, info) => {
  await page.route("**/api/plugins/civitai/comments?*", (route) =>
    new URL(route.request().url()).searchParams.get("cursor")
      ? route.fulfill({ json: { items: [comment("wren", "An older word.")] } })
      : route.fulfill({
          json: {
            cursor: "next",
            items: [
              comment("robin", "Lovely **ink** on this one.", 0, 3),
              comment("painter", "Thanks, it took a while.", 1),
            ],
          },
        }),
  );
  const details = await openModel(page);
  const comments = details.locator("section", { has: page.getByText("Comments", { exact: true }) });
  await expect(comments.getByRole("listitem")).toHaveCount(2);
  await expect(comments.getByText("robin", { exact: true })).toBeVisible();
  // Its formatting shows as formatting.
  await expect(comments.locator("strong")).toHaveText("ink");
  await comments.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("civitai-comments.png") });
  await comments.getByRole("button", { name: "Show More", exact: true }).click();
  await expect(comments.getByRole("listitem")).toHaveCount(3);
  await expect(comments.getByRole("button", { name: "Show More", exact: true })).toHaveCount(0);
});

test("A Civitai model without comments shows no Comments section", async ({ page }) => {
  await page.route("**/api/plugins/civitai/comments?*", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  const details = await openModel(page);
  await expect(details.getByText("Soft ink washes.", { exact: true }).first()).toBeVisible();
  await expect(details.getByText("Comments", { exact: true })).toHaveCount(0);
});
