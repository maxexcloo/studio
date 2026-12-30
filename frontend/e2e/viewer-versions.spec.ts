import { expect, generate, open, test, unique } from "./fixtures";
import { viewerReady } from "./helpers";

test("Choosing a version in Details marks it in place without moving the panel @shared", async ({
  page,
  request,
}) => {
  // Short enough that every version's prompt takes one line, whatever its random part's width: one
  // that wrapped would move what is under it.
  const prompt = unique("A lighthouse");
  const [root] = (await generate(request, { prompt })).results;
  const versions: number[] = [];
  for (const words of ["at dusk", "in fog", "under stars", "in rain", "at dawn"])
    versions.push(
      (
        await generate(request, { prompt: `${prompt} ${words}` }, "done", {
          action: "recreate",
          parentId: root,
        })
      ).results[0]!,
    );
  // Short enough that Details scrolls.
  await page.setViewportSize({ width: 1440, height: 640 });
  await open(page, `/images/${versions[1]}`);
  await viewerReady(page);
  const details = page.getByRole("complementary", { name: "Details", exact: true });
  const current = details.locator("[aria-current]").first();
  await expect(current).toHaveAccessibleName("Show Version 2");
  await expect(details.getByRole("link", { name: /^This/ })).toContainText("Recreated: fog");

  await details.evaluate((el) => (el.scrollTop = 24));
  const sibling = details.getByRole("link", { name: "Show Version 4", exact: true });
  const before = {
    top: await details.evaluate((el) => el.scrollTop),
    y: (await sibling.boundingBox())!.y,
  };
  expect(before.top).toBe(24);
  await sibling.click();
  await expect(page).toHaveURL(new RegExp(`/images/${versions[3]}$`));
  await expect(sibling).toHaveAttribute("aria-current", "true");
  await expect(details.getByRole("link", { name: /^This/ })).toContainText("Recreated: rain");
  expect(await details.evaluate((el) => el.scrollTop)).toBe(before.top);
  expect((await sibling.boundingBox())!.y).toBe(before.y);
});
