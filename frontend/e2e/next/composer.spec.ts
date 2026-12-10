import { expect, isPhone, open, test, unique } from "../fixtures";

test("Build adds phrases by label, applies a pack over their sections and removes one", async ({
  page,
}) => {
  const own = unique("a cat on a windowsill");
  await open(page, "/create");
  await page.getByRole("textbox", { name: "Prompt", exact: true }).fill(own);
  await page.getByRole("button", { name: "Build", exact: true }).click();
  const build = page.getByRole("dialog", { name: "Build", exact: true });
  await build.getByRole("button", { name: "Golden Hour", exact: true }).click();
  await build.getByRole("button", { name: "Film Noir", exact: true }).click();
  await build.getByRole("button", { name: "Remove low angle", exact: true }).click();
  if (isPhone(page)) await build.getByRole("button", { name: "Close", exact: true }).click();
  else await page.keyboard.press("Escape");
  await expect(build).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    `${own}, in a neon-lit alley, cinematic still, high-contrast chiaroscuro`,
  );
  await expect(page.getByRole("button", { name: "Build · 3", exact: true })).toBeVisible();
});
