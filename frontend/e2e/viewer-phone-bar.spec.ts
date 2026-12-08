import { expect, generate, isPhone, test, unique, viewer } from "./fixtures";

test("The phone viewer names its menus in a row above its icons", async ({ page, request }) => {
  test.skip(!isPhone(page), "Desktop names the menus beside the icons in one row.");
  const [media] = (await generate(request, { prompt: unique("A tin robot") })).results;
  await page.goto(`/images/${media}`);
  const recreate = viewer(page).getByRole("button", { name: "Recreate", exact: true });
  const like = viewer(page).getByRole("button", { name: "Like", exact: true });
  await expect(recreate).toHaveText(/Recreate/);
  await expect(like).toHaveText("");
  const [menu, icon] = await Promise.all([recreate.boundingBox(), like.boundingBox()]);
  expect(icon!.y).toBeGreaterThanOrEqual(menu!.y + menu!.height);
  expect(icon!.width).toBeGreaterThanOrEqual(44);
});
