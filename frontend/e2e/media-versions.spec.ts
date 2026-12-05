import { expect, generate, isPhone, test, unique, viewer } from "./fixtures";

test("A changed prompt in the viewer makes a new version it then shows", async ({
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
  await expect(page).not.toHaveURL(new RegExp(`/images/${media}$`));
  await expect(prompt).toHaveValue(changed);

  if (isPhone(page)) return;
  // Desktop keeps the strip open: the new version leads its original.
  await viewer(page).getByRole("radio", { name: "Versions", exact: true }).check({ force: true });
  await viewer(page).getByRole("button", { name: "Show Version 1", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/images/${media}$`));
});
