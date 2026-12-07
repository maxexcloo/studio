import { expect, generate, isPhone, test, unique, viewer } from "./fixtures";

test("A changed prompt in the viewer adds a version beside the original", async ({
  page,
  request,
}) => {
  const original = unique("A brass key");
  const changed = `${original} on velvet`;
  const [media] = (await generate(request, { prompt: original })).results;
  await page.goto(`/images/${media}`);
  const prompt = viewer(page).getByRole("textbox", { name: "Prompt", exact: true });
  await expect(prompt).toHaveValue(original);
  const send = viewer(page).getByRole("button", { name: "Generate", exact: true });
  await expect(send).toBeDisabled();
  await prompt.fill(changed);
  await send.click();
  // The viewer stays on the original, whose versions now include the new one.
  await expect(prompt).toHaveValue(original);
  if (isPhone(page)) return;
  await viewer(page).getByText("Versions", { exact: true }).first().click();
  await viewer(page).getByRole("button", { name: "Show Version 2", exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp(`/images/${media}$`));
  await expect(prompt).toHaveValue(changed);
  await viewer(page).getByRole("button", { name: "Show Version 1", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
});

test("Run Again in the viewer follows the new version until it opens", async ({
  page,
  request,
}) => {
  const [media] = (await generate(request, { prompt: unique("A copper kettle") })).results;
  await page.goto(`/images/${media}`);
  await viewer(page).getByRole("button", { name: "Recreate", exact: true }).click();
  await page.getByRole("menuitem", { name: "Run Again", exact: true }).click();
  // The fake Radiance finishes at once, so the viewer moves straight on to the new version.
  await expect(page).not.toHaveURL(new RegExp(`/images/${media}$`));
  if (isPhone(page)) return;
  await expect(viewer(page).getByRole("radio", { name: "Versions" })).toBeChecked();
  await expect(
    viewer(page).getByRole("button", { name: "Show Version 2", exact: true }),
  ).toBeVisible();
});
