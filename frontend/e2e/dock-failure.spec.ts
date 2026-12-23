import { expect, open, test } from "./fixtures";

test("Models that fail to load leave the bar its height, and the open composer says so in one line", async ({
  page,
}) => {
  await page.route(/\/api\/models(\?.*)?$/, (route) => route.fulfill({ status: 500, json: {} }));
  await open(page, "/images");
  const dock = page.getByRole("form", { name: "Composer", exact: true });
  const retry = dock.getByRole("button", { name: "Try Again", exact: true });
  await expect(retry).toBeVisible({ timeout: 15_000 });
  // Try Again stands alone beside the prompt, with no line over it.
  await expect(dock.getByText("Couldn't load the models.")).toBeHidden();
  const [prompt, action] = await Promise.all(
    [dock.getByRole("textbox"), retry].map((l) => l.boundingBox()),
  );
  expect(action!.y).toBeLessThan(prompt!.y + prompt!.height);
  expect(action!.y + action!.height).toBeGreaterThan(prompt!.y);

  await open(page, "/create");
  const line = page.getByText("Couldn't load the models.");
  await expect(line).toBeVisible({ timeout: 15_000 });
  const [text, again] = await Promise.all(
    [line, line.getByRole("button", { name: "Try Again", exact: true })].map((l) =>
      l.boundingBox(),
    ),
  );
  expect(again!.height).toBeLessThanOrEqual(text!.height);
});
