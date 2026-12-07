import { chooseView, expect, generate, isPhone, test, unique, upload } from "./fixtures";

test("Recreate queues the first 16 selected and keeps the rest selected @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A recreated pebble");
  for (const seed of [1, 2, 3]) await generate(request, { prompt, n: 6, seed });
  await page.goto("/images");
  const search = page.getByRole("textbox", { name: "Search Gallery", exact: true });
  if (isPhone(page))
    await page.getByRole("button", { name: "Search Gallery", exact: true }).click();
  await search.fill(prompt);
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: "Select All", exact: true }).click();
  await expect(page.getByText("18 Selected", { exact: true })).toBeVisible();
  const queued = page.waitForRequest(
    (sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/api/media/recreate",
  );
  await page
    .getByRole("group", { name: "Selected Item Actions", exact: true })
    .getByRole("button", { name: "Recreate", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Recreate", exact: true }).click();
  expect((await queued).postDataJSON().ids).toHaveLength(16);
  await expect(page.getByText("2 Selected", { exact: true })).toBeVisible();
});

test("A selection of uploads offers no Recreate @shared", async ({ page, request }) => {
  const name = unique("Pebble");
  await upload(request, `${name}.png`, [120, 110, 100]);
  await page.goto("/images");
  await chooseView(page, "Uploads");
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: new RegExp(`^Select image: ${name}`) }).click();
  const actions = page.getByRole("group", { name: "Selected Item Actions", exact: true });
  // An image that could start a person turns Edit into a menu.
  await actions.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Reference in Composer" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(actions.getByRole("button", { name: "Recreate", exact: true })).toBeHidden();
});
