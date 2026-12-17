import { expect, open, test, unique } from "./fixtures";

test("Music takes lyrics and the style its card requires, and the song joins the Audio gallery @shared", async ({
  page,
}) => {
  const lyrics = unique("Harbour lights");
  // The Audio page's composer makes audio once a model's card says it does.
  await open(page, "/audio");
  await page.getByRole("textbox", { name: "Lyrics", exact: true }).click();
  await page.getByRole("textbox", { name: "Lyrics", exact: true }).fill(lyrics);
  const generate = page.getByRole("button", { name: "Generate Music", exact: true });
  await expect(generate).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("textbox", { name: "Style", exact: true }).fill("folk");
  const sent = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/jobs",
  );
  await generate.click();
  expect((await sent).status()).toBe(202);
  await page.keyboard.press("Escape");
  await page.getByRole("searchbox", { name: "Search Audio", exact: true }).fill(lyrics);
  await expect(page.locator('[role="button"][data-id]:not([inert] *)')).toHaveCount(1);
});

test("The speech composer's chip row holds still once it settles @shared", async ({ page }) => {
  await open(page, "/audio");
  await page.getByRole("textbox", { name: "Lyrics", exact: true }).click();
  await page
    .getByRole("group", { name: "Generation Inputs", exact: true })
    .getByRole("button")
    .first()
    .click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker.getByRole("textbox", { name: "Search Models", exact: true }).fill("Fixture Speech");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  const row = page.getByRole("group", { name: "Generation Inputs", exact: true });
  await expect(row.getByRole("button", { name: /Default Voice/ })).toBeVisible();
  // Every frame for a second draws the row the same.
  const layouts = await row.evaluate(
    (el) =>
      new Promise<string[]>((resolve) => {
        const seen = new Set<string>();
        const end = performance.now() + 1000;
        const frame = () => {
          const r = el.getBoundingClientRect();
          seen.add(`${r.width}x${r.height}`);
          if (performance.now() < end) requestAnimationFrame(frame);
          else resolve([...seen]);
        };
        requestAnimationFrame(frame);
      }),
  );
  expect(layouts).toHaveLength(1);
});
