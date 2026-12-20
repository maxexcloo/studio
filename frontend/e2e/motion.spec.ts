import { expect, open, ownAppearance, test } from "./fixtures";

test.use({ reducedMotion: "no-preference" });

test("A segmented control's pill opens in place, then follows the choice @shared", async ({
  page,
}) => {
  await ownAppearance(page, { motion: "standard" });
  await open(page, "/settings/appearance");
  const control = page.getByRole("radiogroup", { name: "Animations", exact: true });
  const pill = control.locator(".tabs__indicator");
  const onChoice = () =>
    control.evaluate((el) => {
      const box = (s: string) => el.querySelector(s)!.getBoundingClientRect();
      const a = box(".tabs__indicator"),
        b = box(".tabs__tab[data-checked]");
      return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.width - b.width));
    });
  await expect(pill).toBeVisible();
  expect(await onChoice()).toBeLessThan(1);
  await control.getByRole("radio", { name: "Fast", exact: true }).click({ force: true });
  await expect(page.locator("html")).toHaveAttribute("data-motion", "fast");
  await expect.poll(onChoice).toBeLessThan(1);
});
