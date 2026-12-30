import { expect, test, unique } from "./fixtures";
import { freshTrail, pictures, send } from "./helpers-iterate";

test("A step with wildcards makes each picture from its own prompt, as one step @shared", async ({
  page,
}) => {
  await freshTrail(page);
  await page.getByRole("button", { name: "1 Image", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Count", exact: true })
    .getByRole("button", { name: "3", exact: true })
    .click();
  await page.keyboard.press("Escape");
  const name = unique("Tram");
  const accepted = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/api/jobs"),
  );
  await send(page, `{fixture:slow red|blue|gold} ${name}`);
  expect((await accepted).status()).toBe(202);
  const steps = page.getByRole("region", { name: "Iterate", exact: true }).getByRole("region");
  // The step counts what is still to come while its jobs take turns, one slow enough to see.
  await expect(steps.getByText(/^\d of 3$/)).toBeVisible({ timeout: 15_000 });
  await expect(steps).toHaveCount(1);
  await expect(pictures(page, "Variations")).toHaveCount(3, { timeout: 15_000 });
  await expect(steps).toHaveCount(1);
});
