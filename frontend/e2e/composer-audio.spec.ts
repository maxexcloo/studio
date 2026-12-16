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
  await expect(page.locator('[role="button"][data-id]')).toHaveCount(1);
});
