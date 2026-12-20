import { expect, open, test } from "./fixtures";

test("Models that fail to load say so above the prompt, which keeps its width", async ({
  page,
}) => {
  await page.route(/\/api\/models(\?.*)?$/, (route) => route.fulfill({ status: 500, json: {} }));
  await open(page, "/images");
  const dock = page.getByRole("form", { name: "Composer", exact: true });
  const retry = dock.getByRole("button", { name: "Try Again", exact: true });
  await expect(retry).toBeVisible({ timeout: 15_000 });
  const [bar, prompt, action] = await Promise.all(
    [dock, dock.getByRole("textbox"), retry].map((l) => l.boundingBox()),
  );
  expect(prompt!.width).toBeGreaterThan(bar!.width * 0.8);
  expect(action!.y + action!.height).toBeLessThanOrEqual(prompt!.y + 1);
  expect(action!.x + action!.width).toBeLessThanOrEqual(bar!.x + bar!.width);
});
