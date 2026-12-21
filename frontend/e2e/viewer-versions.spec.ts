import { expect, generate, open, test, unique } from "./fixtures";
import { viewerReady } from "./helpers";

test("Choosing a version in Details marks it in place without moving the panel @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A versioned lighthouse");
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
  // Only the starting version has a title: its line stays reserved for the untitled one.
  const titled = await request.patch(`/api/media/${versions[1]}`, {
    data: { title: "Lighthouse in Fog" },
  });
  expect(titled.ok()).toBe(true);
  // Short enough that Details scrolls.
  await page.setViewportSize({ width: 1440, height: 640 });
  await open(page, `/images/${versions[1]}`);
  await viewerReady(page);
  const details = page.getByRole("complementary", { name: "Details", exact: true });
  const current = details.locator("[aria-current]").first();
  await expect(current).toHaveAccessibleName("Show Version 2");
  await expect(details.getByRole("button", { name: /^This/ })).toContainText("Recreated: fog");

  await details.evaluate((el) => (el.scrollTop = 24));
  const sibling = details.getByRole("button", { name: "Show Version 4", exact: true });
  const before = {
    top: await details.evaluate((el) => el.scrollTop),
    y: (await sibling.boundingBox())!.y,
  };
  expect(before.top).toBe(24);
  await sibling.click();
  await expect(page).toHaveURL(new RegExp(`/images/${versions[3]}$`));
  await expect(sibling).toHaveAttribute("aria-current", "true");
  await expect(details.getByRole("button", { name: /^This/ })).toContainText("Recreated: rain");
  await expect(details.getByRole("button", { name: "Copy Title" })).toHaveCount(0);
  expect(await details.evaluate((el) => el.scrollTop)).toBe(before.top);
  expect((await sibling.boundingBox())!.y).toBe(before.y);
});
