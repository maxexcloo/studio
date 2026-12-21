import { expect, isPhone, test, unique } from "./fixtures";
import { pick } from "./helpers";
import { backToTrails, freshTrail, pictures, row, send } from "./helpers-iterate";

test("Continue From Here branches an earlier step into a trail of its own that outlasts a reload", async ({
  page,
}) => {
  await freshTrail(page);
  const first = unique("A paper boat");
  await send(page, first);
  await expect(pictures(page, first)).toHaveCount(1, { timeout: 15_000 });
  const second = `${first} at sea`;
  await send(page, `fixture:reply {"prompt":"${second}"}`);
  await expect(pictures(page, second)).toHaveCount(1, { timeout: 15_000 });
  await page
    .getByRole("region", { name: first, exact: true })
    .getByRole("button", { name: "Step Actions", exact: true })
    .click();
  await pick(page, "Continue From Here");
  // Phones open the composer's drawer to type the change in.
  if (isPhone(page)) {
    await expect(page.getByRole("dialog", { name: "Composer" })).toBeVisible();
    await page.goBack();
  }
  const steps = page.getByRole("region", { name: "Iterate", exact: true }).getByRole("region");
  await expect(steps).toHaveCount(1);
  await expect(steps.first()).toHaveAccessibleName(first);
  const branched = `${first} in a bath`;
  await send(page, `fixture:reply {"prompt":"${branched}"}`);
  await expect(pictures(page, branched)).toHaveCount(1, { timeout: 15_000 });
  await page.reload();
  if (isPhone(page)) await backToTrails(page);
  await row(page, branched).getByRole("button").first().click();
  await expect(steps).toHaveCount(2);
  await expect(steps.first()).toHaveAccessibleName(first);
  await expect(steps.last()).toHaveAccessibleName(branched);
  // The trail it branched from is as it was.
  await page.getByRole("button", { name: `From ${first}`, exact: true }).click();
  await expect(steps).toHaveCount(2);
  await expect(steps.last()).toHaveAccessibleName(second);
});
