import { expect, generate, open, test, unique } from "./fixtures";
import { searchFor, tile, viewerReady } from "./helpers";

test("Recreate's More Like This offers Count, the other models, Original Model and Choose…, as Run Again does @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A moved cove");
  const [made] = (await generate(request, { prompt })).results;
  const more = page.getByRole("menuitem", { name: "More Like This", exact: true });
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const menu = async (splitMore = true) => {
    await open(page, "/images");
    await searchFor(page, prompt, 1);
    await tile(page, made!).click({ button: "right" });
    await item("More in Recreate").click();
    await expect(more).toBeVisible();
    await (splitMore ? item("More in More Like This") : more).click();
  };
  const sent = () =>
    page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/plugins/chat/more"));
  await page.route("**/api/plugins/chat/more", (route) => route.fulfill({ status: 202, json: [] }));

  await menu();
  await expect(
    page
      .getByRole("menu")
      .last()
      .getByRole("menuitem", { name: /^Count/ }),
  ).toBeVisible();
  await expect(item("Fixture Image")).toBeVisible();
  await expect(item("Fixture Inpaint")).toBeVisible();
  await expect(item("Choose…")).toBeVisible();
  // Its own model runs it as a plain More Like This did: four of them, on the model it has.
  const plain = sent();
  await page.getByRole("menuitem", { name: /^Original Model/ }).click();
  const body = (await plain).postDataJSON();
  expect(body).toMatchObject({ id: made, count: 4 });
  expect(body.generationModel).toBeUndefined();

  // Clicking the split More Like This label runs its default action directly without opening its submenu.
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  await tile(page, made!).click({ button: "right" });
  await item("More in Recreate").click();
  const direct = sent();
  await more.click();
  expect((await direct).postDataJSON()).toMatchObject({ id: made, count: 4 });

  // The item's model fails in Radiance, so More Like This has no direct default and opens the model list.
  await page.route("**/api/models", async (route) => {
    const models = await (await route.fetch()).json();
    for (const m of models.data) if (m.id === "fixture-image") m.state = "failed";
    await route.fulfill({ json: models });
  });
  await menu(false);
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

test("Run Again takes a new seed, and keeps the item's with Same Seed ticked @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A repeated cove");
  const [made] = (await generate(request, { prompt, seed: 4242 })).results;
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  const menu = async () => {
    await tile(page, made!).click({ button: "right" });
    await page.getByRole("menuitem", { name: "More in Recreate", exact: true }).click();
    await page.getByRole("menuitem", { name: "More in Run Again", exact: true }).click();
  };
  await page.route("**/api/jobs", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 202, json: { jobs: [] } })
      : route.fallback(),
  );
  const run = async () => {
    const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/jobs"));
    await page.getByRole("menuitem", { name: /^Original Model/ }).click();
    return (await sent).postDataJSON();
  };
  await menu();
  const same = page.getByRole("menuitemcheckbox", { name: "Same Seed", exact: true });
  await expect(same).toHaveAttribute("aria-checked", "false");
  expect((await run()).request.seed).toBeUndefined();
  await menu();
  await same.click();
  await expect(same).toHaveAttribute("aria-checked", "true");
  expect((await run()).request.seed).toBe(4242);
  // The viewer's key keeps it too.
  await tile(page, made!).click();
  await viewerReady(page);
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/jobs"));
  await page.keyboard.press("r");
  expect((await sent).postDataJSON().request.seed).toBe(4242);
});

test("More Like This offers Count with no other model to run on @shared", async ({
  page,
  request,
}) => {
  const prompt = unique("A lone cove");
  const [made] = (await generate(request, { prompt })).results;
  await page.route("**/api/models", async (route) => {
    const models = await (await route.fetch()).json();
    models.data = models.data.filter(
      (m: { id: string; capabilities?: { chat?: boolean } }) =>
        m.id === "fixture-image" || m.capabilities?.chat,
    );
    await route.fulfill({ json: models });
  });
  await page.route("**/api/plugins/cloud/models", (route) => route.fulfill({ json: { data: [] } }));
  await page.route("**/api/plugins/chat/more", (route) => route.fulfill({ status: 202, json: [] }));
  await open(page, "/images");
  await searchFor(page, prompt, 1);
  await tile(page, made!).click({ button: "right" });
  await page.getByRole("menuitem", { name: "More in Recreate", exact: true }).click();
  await page.getByRole("menuitem", { name: "More in More Like This", exact: true }).click();
  // Recreate has a Count of its own, so More Like This's is found in its submenu.
  await page
    .getByRole("menu")
    .last()
    .getByRole("menuitem", { name: /^Count/ })
    .click();
  await page.getByRole("menuitemradio", { name: "2", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Choose…", exact: true })).toHaveCount(0);
  const sent = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/api/plugins/chat/more"),
  );
  await page.getByRole("menuitem", { name: /^Original Model/ }).click();
  expect((await sent).postDataJSON()).toMatchObject({ id: made, count: 2 });
});
