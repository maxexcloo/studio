import { expect, open, test, unique } from "./fixtures";
import { searchFor } from "./helpers";

test("Music takes lyrics and the style its card requires, and the song joins the Audio gallery @shared", async ({
  page,
}) => {
  const lyrics = unique("Harbour lights");
  await open(page, "/create");
  await page.getByRole("radio", { name: "Audio", exact: true }).click();
  await page.getByRole("textbox", { name: "Lyrics", exact: true }).fill(lyrics);
  const generate = page.getByRole("button", { name: "Generate Music", exact: true });
  await expect(generate).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("textbox", { name: "Style", exact: true }).fill("folk");
  const sent = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/jobs",
  );
  await generate.click();
  expect((await sent).status()).toBe(202);
  await open(page, "/audio");
  await searchFor(page, lyrics, 1);
});
