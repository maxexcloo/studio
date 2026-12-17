import { expect, generate, open, test, unique } from "./fixtures";
import { tile } from "./helpers";

test("An audio tile and the viewer say what the clip is and play it @shared", async ({
  page,
  request,
}) => {
  const lyrics = unique("Lanterns on the water");
  const [clip] = (
    await generate(
      request,
      { prompt: `${lyrics}, we sail till dawn`, instructions: "Folk" },
      "done",
      {
        kind: "audio",
        model: "fixture-music",
      },
    )
  ).results;
  await open(page, "/audio");
  await page.getByRole("searchbox", { name: "Search Audio", exact: true }).fill(lyrics);
  const t = tile(page, clip!);
  // Its first words name it, its kind and length follow, and it plays in place.
  await expect(t).toHaveAccessibleName(lyrics);
  await expect(t).toContainText("Music · 0:01");
  await t.getByRole("button", { name: "Play", exact: true }).click();
  await expect(t.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await t.getByRole("button", { name: "Pause", exact: true }).click();
  // The viewer shows the words it was made from with a player of its own, which has no Mute.
  await t.click({ position: { x: 8, y: 60 } });
  await expect(page).toHaveURL(new RegExp(`/audio/${clip}$`));
  await expect(page.getByRole("heading", { name: "Lyrics", exact: true })).toBeVisible();
  await expect(
    page.getByText(`${lyrics}, we sail till dawn`, { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Folk", { exact: true }).first()).toBeVisible();
  await expect(
    page.locator("[data-chrome]").getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Mute|Unmute)$/ })).toHaveCount(0);
});
