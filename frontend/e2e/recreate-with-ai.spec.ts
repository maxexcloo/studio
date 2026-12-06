import { expect, test, unique, upload, viewer } from "./fixtures";

test("Recreate with AI opens the composer with a prompt written for an upload @shared", async ({
  page,
  request,
}) => {
  // The fake Radiance reads the image and writes a fixed prompt for it.
  const media = await upload(request, `${unique("Barn")}.png`, [180, 40, 40], [768, 512]);
  await page.goto(`/images/${media}`);
  await viewer(page).getByRole("button", { name: "Recreate", exact: true }).click();
  await page.getByRole("menuitem", { name: "Recreate with AI", exact: true }).click();
  await page.getByRole("menuitem", { name: "Prompt Only", exact: true }).click();
  await expect(viewer(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue(
    "A small synthetic landscape with a bright foreground, soft daylight",
  );
});
