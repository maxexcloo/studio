import { chooseView, expect, generate, isPhone, test, unique, upload } from "./fixtures";

test("Recreate queues the first 16 selected and keeps the rest selected @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A recreated pebble");
  await Promise.all([1, 2, 3].map((seed) => generate(request, { prompt, n: 6, seed })));
  // Queuing 16 recreates of six images each would hold the shared fake Radiance up for every
  // other spec, so Studio's answer is stood in for; what the selection sends is the outcome.
  const sent: number[][] = [];
  await page.route("**/api/media/recreate", (route) => {
    sent.push(route.request().postDataJSON().ids);
    return route.fulfill({ json: [] });
  });
  await page.goto("/images");
  const search = page.getByRole("textbox", { name: "Search Gallery", exact: true });
  if (isPhone(page))
    await page.getByRole("button", { name: "Search Gallery", exact: true }).click();
  await search.fill(prompt);
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: "Select All", exact: true }).click();
  await expect(page.getByText("18 Selected", { exact: true })).toBeVisible();
  await page
    .getByRole("group", { name: "Selected Item Actions", exact: true })
    .getByRole("button", { name: "Recreate", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Recreate", exact: true }).click();
  await expect(page.getByText("2 Selected", { exact: true })).toBeVisible();
  expect(sent.map((ids) => ids.length)).toEqual([16]);
});

test("A selection of uploads offers no Recreate @shared", async ({ page, request }) => {
  const name = unique("Pebble");
  await upload(request, `${name}.png`, [120, 110, 100]);
  await page.goto("/images");
  await chooseView(page, "Uploads");
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: new RegExp(`^Select image: ${name}`) }).click();
  const actions = page.getByRole("group", { name: "Selected Item Actions", exact: true });
  await expect(actions.getByRole("button", { name: "Reference in Composer" })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Recreate", exact: true })).toBeHidden();
});
