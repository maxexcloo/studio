import { expect, generate, test, tile, unique, viewer } from "./fixtures";

/** Item actions every tile menu offers. */
const actions = ["Similar", "Favourite", "Like", "Dislike", "Delete"];

test("A tile's context menu likes it without opening the viewer @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A liked boathouse");
  const { results } = await generate(request, { prompt });
  await page.goto("/images");
  await tile(page, prompt).click({ button: "right" });
  // Like, Dislike and Favourite are toggles, each saying whether it is on.
  const like = page.getByRole("menuitemcheckbox", { name: "Like", exact: true });
  await expect(like).not.toBeChecked();
  await like.click();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(viewer(page)).toBeHidden();
  await expect
    .poll(async () => (await (await request.get(`/api/media/${results[0]}`)).json()).verdict)
    .toBe("like");
  await tile(page, prompt).click({ button: "right" });
  await expect(like).toBeChecked();
  await expect(
    page.getByRole("menuitemcheckbox", { name: "Dislike", exact: true }),
  ).not.toBeChecked();
});

test("A tile's ⋯ opens the same actions as its context menu @shared", async ({ page, request }) => {
  const prompt = unique("A menu lighthouse");
  await generate(request, { prompt });
  await page.goto("/images");
  for (const open of [
    () => tile(page, prompt).click({ button: "right" }),
    () => page.getByRole("button", { name: `Actions for ${prompt}`, exact: true }).click(),
  ]) {
    await open();
    for (const name of actions)
      await expect(
        page
          .getByRole("menuitem", { name, exact: true })
          .or(page.getByRole("menuitemcheckbox", { name, exact: true })),
      ).toBeVisible();
    // Escape closes one layer at a time, so a side menu the pointer opened goes first.
    await expect(async () => {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menuitemcheckbox", { name: "Like", exact: true })).toBeHidden({
        timeout: 500,
      });
    }).toPass();
  }
});

test("Similar from a tile's menu filters the gallery by it until removed @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A similar seawall");
  await generate(request, { prompt });
  await page.goto("/images");
  await page.getByRole("button", { name: `Actions for ${prompt}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Similar", exact: true }).click();
  const remove = page.getByRole("button", {
    name: `Remove Similar to ${prompt} Filter`,
    exact: true,
  });
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(remove).toBeHidden();
  await expect(tile(page, prompt)).toBeVisible();
});
