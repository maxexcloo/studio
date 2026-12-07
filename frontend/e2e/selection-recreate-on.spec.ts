import { expect, generate, isPhone, test, unique } from "./fixtures";

test("Recreate On pairs each selected image with its run on the model and opens the last @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A paired shell");
  await generate(request, { prompt, n: 2, seed: 4 });
  await page.goto("/images");
  const search = page.getByRole("textbox", { name: "Search Gallery", exact: true });
  if (isPhone(page))
    await page.getByRole("button", { name: "Search Gallery", exact: true }).click();
  await search.fill(prompt);
  await page.getByRole("button", { name: "Select Items" }).click();
  await page.getByRole("button", { name: "Select All", exact: true }).click();
  await expect(page.getByText("2 Selected", { exact: true })).toBeVisible();
  const paired: number[] = [];
  page.on("request", (sent) => {
    if (new URL(sent.url()).pathname === "/api/plugins/compare/comparisons/recreate")
      paired.push(sent.postDataJSON().mediaId);
  });
  await page
    .getByRole("group", { name: "Selected Item Actions", exact: true })
    .getByRole("button", { name: "Recreate", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Recreate On Fixture Inpaint", exact: true }).click();
  await expect(page).toHaveURL(/\/compare\/\d+$/);
  expect(paired).toHaveLength(2);
  const id = new URL(page.url()).pathname.split("/").pop();
  const { variants } = await (await request.get(`/api/plugins/compare/comparisons/${id}`)).json();
  expect(
    variants.map(({ label, model }: { label: string; model: string }) => [label, model]),
  ).toEqual([
    ["Original", "fixture-image"],
    ["", "fixture-inpaint"],
  ]);
});
