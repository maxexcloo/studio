import { expect, open, test, unique } from "./fixtures";
import { browser } from "./helpers-browse";

test("A post whose import is deleted offers Import again", async ({ page, request }) => {
  // A subreddit whose posts are this run's alone, so the import is new.
  const own = unique("").trim().toLowerCase();
  await open(page, `/browse/reddit/r/own_${own}`);
  await browser(page).locator(`[data-post=heron1${own}]`).click();
  const button = (name: string) =>
    page.locator("[data-chrome]").getByRole("toolbar").getByRole("button", { name, exact: true });
  const made = page.waitForResponse(
    (r) => r.request().method() === "POST" && /\/posts\/[^/]+\/import$/.test(r.url()),
  );
  await button("Import").click();
  const { id } = (await (await made).json()) as { id: number };
  await expect(button("Show in Gallery")).toBeVisible();
  expect((await request.delete(`/api/media/${id}`)).ok()).toBe(true);
  await expect(button("Import")).toBeVisible();
  await expect(button("Show in Gallery")).toHaveCount(0);
});
