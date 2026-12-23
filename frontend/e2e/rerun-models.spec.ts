import { expect, generate, open, test, unique } from "./fixtures";
import { searchFor, tile } from "./helpers";

test("More Like This offers Count, the other models, Original Model and Choose…, as Run Again does @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A moved cove");
  const [made] = (await generate(request, { prompt })).results;
  const more = page.getByRole("menuitem", { name: "More Like This", exact: true });
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const menu = async () => {
    await open(page, "/images");
    await searchFor(page, prompt, 1);
    await tile(page, made!).click({ button: "right" });
    await expect(more).toBeVisible();
    await more.click();
  };
  const sent = () =>
    page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/plugins/chat/more"));
  await page.route("**/api/plugins/chat/more", (route) => route.fulfill({ status: 202, json: [] }));

  await menu();
  await expect(page.getByRole("menuitem", { name: /^Count/ })).toBeVisible();
  await expect(item("Fixture Inpaint")).toBeVisible();
  await expect(item("Choose…")).toBeVisible();
  // Its own model runs it as a plain More Like This did: four of them, on the model it has.
  const plain = sent();
  await page.getByRole("menuitem", { name: /^Original Model/ }).click();
  const body = (await plain).postDataJSON();
  expect(body).toMatchObject({ id: made, count: 4 });
  expect(body.generationModel).toBeUndefined();

  // The item's model fails in Radiance.
  await page.route("**/api/models", async (route) => {
    const models = await (await route.fetch()).json();
    for (const m of models.data) if (m.id === "fixture-image") m.state = "failed";
    await route.fulfill({ json: models });
  });
  await menu();
  await expect(page.getByRole("menuitem", { name: /^Original Model/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(item("Fixture Image")).toHaveCount(0);
  const other = sent();
  await item("Fixture Inpaint").click();
  expect((await other).postDataJSON()).toMatchObject({
    id: made,
    generationModel: "fixture-inpaint",
  });
});
