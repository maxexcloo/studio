import { expect, isPhone, open, test, unique } from "./fixtures";
import {
  backToTrails,
  freshTrail,
  newTrail,
  pictures,
  row,
  send,
  TRAIL_STEP,
} from "./helpers-iterate";

test("A change finishes on its own trail after the page has left it", async ({ page }) => {
  await freshTrail(page);
  const first = unique("A red lighthouse");
  await send(page, first);
  await expect(pictures(page, first)).toHaveCount(1);
  const back = async () => {
    if (isPhone(page)) await backToTrails(page);
    await row(page, first).getByRole("button").first().click();
  };
  const leaves = async (name: string, leave: () => Promise<unknown>) => {
    const change = `fixture:reply {"prompt":"${name}"}`;
    const accepted = page.waitForResponse(TRAIL_STEP);
    await send(page, change);
    expect((await accepted).status()).toBe(202);
    await leave();
    await back();
    await expect(pictures(page, name)).toHaveCount(1, { timeout: 15_000 });
    const step = page.getByRole("region", { name, exact: true });
    await expect(step.getByText(change, { exact: true })).toBeVisible();
  };
  // Another trail takes a step of its own, which stays on that trail.
  const other = unique("A green tram");
  await leaves(`${first} in fog`, async () => {
    await newTrail(page);
    await expect(page.getByRole("region", { name: `${first} in fog`, exact: true })).toHaveCount(0);
    await send(page, other);
    await expect(page.getByRole("region", { name: other, exact: true })).toBeVisible();
  });
  await expect(page.getByRole("region", { name: other, exact: true })).toHaveCount(0);
  // Nothing of the page that asked is left once it loads again.
  await leaves(`${first} at dusk`, async () => {
    await open(page, "/images");
    await open(page, "/iterate");
  });
});
