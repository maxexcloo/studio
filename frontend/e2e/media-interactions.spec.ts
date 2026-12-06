import { expect, generate, openDetails, test, tile, unique, viewer } from "./fixtures";

test("Download saves the shown file", async ({ page, request }) => {
  const prompt = unique("A saved compass");
  const [media] = (await generate(request, { prompt })).results;
  await page.goto(`/images/${media}`);
  const download = page.waitForEvent("download");
  await viewer(page).getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("menuitem", { name: "Download", exact: true }).click();
  expect((await download).suggestedFilename()).toBe(`studio-${media}.png`);
});

test("A title and notes set in Details rename the item in the gallery", async ({
  page,
  request,
}) => {
  const prompt = unique("An untitled bridge");
  const title = unique("Bridge at dusk");
  const [media] = (await generate(request, { prompt })).results;
  await page.goto(`/images/${media}`);
  const details = await openDetails(page, prompt);
  await details.getByRole("button", { name: "Edit Title & Notes", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Title & Notes", exact: true });
  await dialog.getByRole("textbox", { name: "Title", exact: true }).fill(title);
  await dialog.getByRole("textbox", { name: "Notes", exact: true }).fill("Keep for the series.");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.goto("/images");
  await expect(tile(page, title)).toBeVisible();
  await expect(tile(page, prompt)).toHaveCount(0);
});

test("Details formats a result's size once and shows its timing", async ({ page, request }) => {
  const prompt = unique("A timed kettle");
  await generate(request, { prompt, size: "1024x768" });
  await page.goto("/images");
  await tile(page, prompt).click();
  const details = await openDetails(page, prompt);
  const row = (label: string) =>
    details
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name: label, exact: true }) });
  await expect(row("Size")).toContainText("1024 × 768");
  await expect(row("Total")).toBeVisible();
});
