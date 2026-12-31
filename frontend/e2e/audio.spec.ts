import { expect, generate, open, test, unique } from "./fixtures";
import { action, chooseView, pick, tab, tile, viewButton, viewerReady } from "./helpers";

test("An audio tile and the viewer say what the clip is and play it @shared", async ({
  page,
  request,
}) => {
  const lyrics = unique("Lanterns on the Water");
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
  await open(page, "/videos?output=audio");
  await page.getByRole("textbox", { name: "Search Audio", exact: true }).fill(lyrics);
  const t = tile(page, clip!);
  // Its first words name it, its kind and length follow, and it plays in place.
  await expect(t).toHaveAccessibleName(lyrics);
  await expect(t.getByText("0:01", { exact: true })).toBeVisible();
  await expect(t).toContainText("Music");
  // Play stands before its two lines, centred on them. All are read at once, as the tile moves up
  // when the search takes the day's heading away.
  const [play, title, kind] = await t
    .getByRole("button", { name: "Play", exact: true })
    .or(t.getByText(lyrics, { exact: true }))
    .or(t.getByText("Music", { exact: true }))
    .evaluateAll((found) =>
      found.map((el) => {
        const { height, width, x, y } = el.getBoundingClientRect();
        return { height, width, x, y };
      }),
    );
  expect(play!.x + play!.width).toBeLessThanOrEqual(title!.x);
  expect(
    Math.abs(play!.y + play!.height / 2 - (title!.y + kind!.y + kind!.height) / 2),
  ).toBeLessThanOrEqual(1);
  await t.getByRole("button", { name: "Play", exact: true }).click();
  await expect(t.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await t.getByRole("button", { name: "Pause", exact: true }).click();
  // The viewer shows the words it was made from on a stage of its own, with no Mute.
  await t.click({ position: { x: 8, y: 60 } });
  await expect(page).toHaveURL(new RegExp(`/videos/${clip}$`));
  await expect(page.getByRole("heading", { name: "Lyrics", exact: true })).toBeVisible();
  await expect(
    page.getByText(`${lyrics}, we sail till dawn`, { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Folk", { exact: true }).first()).toBeVisible();
  const position = page.getByRole("slider", { name: "Position", exact: true });
  await expect(
    position.locator("..").getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Mute|Unmute)$/ })).toHaveCount(0);
  // Its waveform seeks by key while focused, without paging, and by a tap.
  await expect(position).toHaveAttribute("aria-valuemax", "1");
  await position.focus();
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveAttribute("aria-valuenow", "1");
  await expect(page).toHaveURL(new RegExp(`/videos/${clip}$`));
  await position.click({ position: { x: 4, y: 8 } });
  await expect(position).not.toHaveAttribute("aria-valuenow", "1");
});

test("An audio clip's Recreate runs it again and opens it in the composer over the viewer @shared", async ({
  page,
  request,
}) => {
  const lyrics = unique("Harbour Bells at Noon");
  const [clip] = (
    await generate(request, { prompt: lyrics, instructions: "Folk" }, "done", {
      kind: "audio",
      model: "fixture-music",
    })
  ).results;
  await open(page, `/videos/${clip}`);
  await viewerReady(page);
  // It has no picture, so none of the other create menus.
  await expect(action(page, "Animate")).toHaveCount(0);
  await action(page, "Recreate").click();
  // One clip a request, sung as written: no count and no written change.
  await expect(page.getByRole("menuitem", { name: "Count", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Custom…", exact: true })).toHaveCount(0);
  await pick(page, "Run Again");
  await expect
    .poll(async () => {
      const found = await request.get(
        `/api/media?${new URLSearchParams({ kind: "audio", q: lyrics })}`,
      );
      return ((await found.json()) as { items: unknown[] }).items.length;
    })
    .toBe(2);
  await action(page, "Recreate").click();
  await pick(page, "Recreate in Composer");
  const composer = page.getByRole("dialog", { name: "Composer", exact: true });
  await expect(composer.getByRole("textbox").first()).toHaveValue(lyrics);
});

test("A song opens the video composer as its soundtrack, on a model that takes one @shared", async ({
  page,
  request,
}) => {
  const [song] = (
    await generate(request, { prompt: unique("Slipway song"), instructions: "Folk" }, "done", {
      kind: "audio",
      model: "fixture-music",
    })
  ).results;
  await open(page, `/videos/${song}`);
  await viewerReady(page);
  await action(page, "More").click();
  await pick(page, "Reference in Composer");
  const composer = page.getByRole("dialog", { name: "Composer", exact: true });
  await expect(
    composer.getByRole("button", { name: "Preview Song", exact: true }).first(),
  ).toBeVisible();
  await expect(composer.getByRole("button", { name: /Fixture Video Frames/ })).toBeVisible();
});

test("Videos lists videos and audio together or either alone, and remembers which @shared", async ({
  page,
  request,
}) => {
  const words = unique("Tidal Bells");
  const [song] = (
    await generate(request, { prompt: words, instructions: "Folk" }, "done", {
      kind: "audio",
      model: "fixture-music",
    })
  ).results;
  const [clip] = (
    await generate(request, { prompt: words }, "done", { kind: "video", model: "fixture-video" })
  ).results;
  await open(page, "/videos");
  await page.getByRole("textbox", { name: "Search Videos", exact: true }).fill(words);
  await expect(tile(page, song!)).toBeVisible();
  await expect(tile(page, clip!)).toBeVisible();
  // Another output keeps the search.
  await chooseView(page, "Audio", "Videos");
  await expect(tile(page, clip!)).toHaveCount(0);
  await expect(tile(page, song!)).toBeVisible();
  await chooseView(page, "Videos", "Videos");
  await expect(tile(page, song!)).toHaveCount(0);
  await expect(tile(page, clip!)).toBeVisible();
  await page.reload();
  await expect(tile(page, clip!)).toBeVisible();
  await expect(tile(page, song!)).toHaveCount(0);
});

test("The composer follows Videos to Audio, and back to video on All", async ({
  page,
  request,
}) => {
  await generate(request, { prompt: unique("Harbour Bell"), instructions: "Folk" }, "done", {
    kind: "audio",
    model: "fixture-music",
  });
  await open(page, "/videos");
  const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
  await expect(prompt).toHaveAttribute("placeholder", "Describe a video…");
  await chooseView(page, "Audio", "Videos");
  // Audio's box is named for what its model makes.
  await expect(page.getByRole("textbox", { name: /^(Lyrics|Text)$/ })).toBeVisible();
  await chooseView(page, "All", "Videos");
  await expect(prompt).toHaveAttribute("placeholder", "Describe a video…");
  await page.reload();
  await expect(prompt).toHaveAttribute("placeholder", "Describe a video…");
});

test("Audio's old addresses open the same places on Videos @shared", async ({ page, request }) => {
  const [song] = (
    await generate(request, { prompt: unique("Old Address"), instructions: "Folk" }, "done", {
      kind: "audio",
      model: "fixture-music",
    })
  ).results;
  await open(page, `/audio/${song}`);
  await expect(page).toHaveURL(new RegExp(`/videos/${song}$`));
  await viewerReady(page);
  await open(page, "/audio");
  await expect(page).toHaveURL(/\/videos$/);
  await expect(tab(page, "Videos")).toHaveAttribute("aria-current", "page");
  await expect(viewButton(page, "Videos")).toContainText("Audio");
});
