import { chooseView, expect, generate, test, unique, upload } from "./fixtures";

test("Recreate queues the first 16 selected and keeps the rest selected @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A recreated pebble");
  // One image a job, so the recreates add 16 images, not a multiple, to the shared fake Radiance.
  await Promise.all(Array.from({ length: 17 }, (_, seed) => generate(request, { prompt, seed })));
  await page.goto(`/images?q=${encodeURIComponent(prompt)}`);
  // The toolbar settles on the search's count before Select Items is pressed; a press while the
  // count and the route's search cue still land can miss the button.
  await expect(page.getByText("17 Images", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: "Select All", exact: true }).click();
  await expect(page.getByText("17 Selected", { exact: true })).toBeVisible();
  const queued = page.waitForRequest(
    (sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/api/media/recreate",
  );
  await page
    .getByRole("group", { name: "Selected Item Actions", exact: true })
    .getByRole("button", { name: "Recreate", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Recreate", exact: true }).click();
  expect((await queued).postDataJSON().ids).toHaveLength(16);
  await expect(page.getByText("1 Selected", { exact: true })).toBeVisible();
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
