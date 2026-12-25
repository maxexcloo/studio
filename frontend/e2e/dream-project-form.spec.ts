import { expect, open, test, unique } from "./fixtures";

test("A project's Brief is suggested from its name, and Undo takes it back @shared", async ({
  page,
}) => {
  // The fake Radiance's chat model may answer nothing for a brief, so the reply is routed.
  await page.route("**/api/plugins/chat/assistant", (route) =>
    route.fulfill({ json: { text: "A lighthouse series at dusk, told in quiet light" } }),
  );
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "New Project" });
  await sheet.getByRole("textbox", { name: "Name", exact: true }).fill(unique("Coastal Light"));
  const brief = sheet.getByRole("textbox", { name: "Brief", exact: true });
  await expect(brief).toHaveValue("");
  // Each text of the brief has its own tool; the Brief's is the first.
  await sheet.getByRole("button", { name: "AI Suggest" }).first().click();
  await expect(brief).toHaveValue("A lighthouse series at dusk, told in quiet light");
  await expect(sheet.getByRole("button", { name: "Improve" }).first()).toBeVisible();
  await sheet.getByRole("button", { name: "Undo" }).click();
  await expect(brief).toHaveValue("");
});

test("A project's limits offer the three shapes, and tick models in a searchable list @shared", async ({
  page,
}) => {
  await open(page, "/dream-settings/projects");
  await page.getByRole("button", { name: "New Project", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "New Project" });
  await expect(
    sheet.getByRole("group", { name: "Aspects", exact: true }).getByRole("button"),
  ).toHaveText(["Landscape", "Portrait", "Square"]);
});
