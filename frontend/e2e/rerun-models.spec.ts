import { expect, generate, open, test, unique } from "./fixtures";
import { searchFor, tile } from "./helpers";

test("More Like This runs at once on its model, and offers others once it's gone @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A moved cove");
  const [made] = (await generate(request, { prompt })).results;
  const more = page.getByRole("menuitem", { name: "More Like This", exact: true });
  const menu = async () => {
    await open(page, "/images");
    await searchFor(page, prompt, 1);
    await tile(page, made!).click({ button: "right" });
    await expect(more).toBeVisible();
  };

  await menu();
  await expect(more).not.toHaveAttribute("aria-haspopup");

  // The item's model fails in Radiance.
  await page.route("**/api/models", async (route) => {
    const models = await (await route.fetch()).json();
    for (const m of models.data) if (m.id === "fixture-image") m.state = "failed";
    await route.fulfill({ json: models });
  });
  const sent = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/api/plugins/chat/more"),
  );
  await page.route("**/api/plugins/chat/more", (route) => route.fulfill({ status: 202, json: [] }));
  await menu();
  await expect(more).toHaveAttribute("aria-haspopup");
  const other = page.getByRole("menuitem", { name: "Fixture Inpaint", exact: true });
  await more.click();
  await expect(other).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Original Model" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(page.getByRole("menuitem", { name: "Fixture Image", exact: true })).toHaveCount(0);
  await other.click();
  expect((await sent).postDataJSON()).toMatchObject({
    id: made,
    generationModel: "fixture-inpaint",
  });
});
