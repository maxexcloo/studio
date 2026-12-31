import { expect, generate, open, test, unique } from "./fixtures";
import { openResults, shown, tile, viewerReady } from "./helpers";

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

test("A version joining the viewer leaves each picture under its own details @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A counted quay");
  await generate(request, { prompt, count: 5 });
  await openResults(page, prompt, 5);
  // A version has its original's title, so the search would find it: left out here, it joins the
  // viewer from outside what that pages through. Only once the search applies, which five tiles
  // show: a list not yet searched takes in whatever changes, the version and other specs' too.
  await page.route(/\/api\/media\?/, async (route) => {
    const response = await route.fetch(),
      json = await response.json();
    json.items = json.items?.filter((m: { prompt: string }) => m.prompt === prompt);
    await route.fulfill({ response, json });
  });
  const ids = await page
    .locator(`a[data-id]${shown}`)
    .evaluateAll((all) => all.map((a) => Number((a as HTMLElement).dataset.id)));
  const [version] = (
    await generate(request, { prompt: unique("Fog") }, "done", {
      action: "recreate",
      parentId: ids[0],
    })
  ).results;
  const shows = async (id: number) => {
    await expect(page).toHaveURL(new RegExp(`/images/${id}(\\?|$)`));
    await expect(
      page.locator(".pswp__item:not([aria-hidden='true']) .pswp__img:not(.pswp__img--placeholder)"),
    ).toHaveAttribute("src", new RegExp(`/media/${id}/`));
  };
  const step = async (key: "ArrowLeft" | "ArrowRight", id: number) => {
    await page.keyboard.press(key);
    await shows(id);
  };
  await tile(page, ids[2]!).click();
  await viewerReady(page);
  await shows(ids[2]!);
  await step("ArrowLeft", ids[1]!);
  await step("ArrowLeft", ids[0]!);
  await page
    .getByRole("complementary", { name: "Details", exact: true })
    .getByRole("link", { name: "Show Version 1", exact: true })
    .click();
  await shows(version!);
  for (const id of ids.slice(1)) await step("ArrowRight", id);
});
