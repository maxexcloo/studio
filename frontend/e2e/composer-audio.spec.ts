import type { Page } from "@playwright/test";

import { expect, generate, open, test, unique } from "./fixtures";
import { shown, tile } from "./helpers";

test("Music takes lyrics and the style its card requires, and the song joins the gallery @shared", async ({
  page,
}) => {
  const lyrics = unique("Harbour lights");
  // Videos listing audio makes audio once a model's card says it does.
  await open(page, "/videos?output=audio");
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
  await expect(generate).toBeHidden();
  await page.getByRole("textbox", { name: "Search Audio", exact: true }).fill(lyrics);
  await expect(page.locator(`a[data-id]${shown}`)).toHaveCount(1);
});

async function openSpeech(page: Page) {
  await open(page, "/videos?output=audio");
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
  return page.getByRole("group", { name: "Generation Inputs", exact: true });
}

test("The voice picker lists the library's voices and the model's own @shared", async ({
  page,
}) => {
  const row = await openSpeech(page);
  await row.getByRole("button", { name: /Default Voice/ }).click();
  const voices = page.getByRole("dialog", { name: "Voice", exact: true });
  for (const name of ["Coral", "Harbour", "Lighthouse"])
    await expect(voices.getByRole("button", { name, exact: true })).toBeVisible();
  await voices.getByRole("button", { name: "Wren", exact: true }).click();
  await expect(row.getByRole("button", { name: /Voice · Wren/ })).toBeVisible();
});

test("A clip saved as a voice speaks again, and is renamed and deleted from the Voice picker @shared", async ({
  page,
  request,
}) => {
  const words = unique("Mind the tide");
  const [clip] = (
    await generate(request, { prompt: words }, "done", { kind: "audio", model: "fixture-speech" })
  ).results;
  await open(page, `/videos?output=audio&q=${encodeURIComponent(words)}`);
  await tile(page, clip!).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Save Voice…/ }).click();
  const form = page.getByRole("dialog", { name: "Save Voice", exact: true });
  await expect(form.getByRole("textbox", { name: "Transcript", exact: true })).toHaveValue(words);
  const name = unique("Tide");
  await form.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toBeHidden();

  const row = await openSpeech(page);
  await row.getByRole("button", { name: /Default Voice/ }).click();
  const voices = page.getByRole("dialog", { name: "Voice", exact: true });
  await voices.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await expect(row.getByRole("button", { name: `Voice · ${name}` })).toBeVisible();
  await row.getByRole("button", { name: `Voice · ${name}` }).click();
  await voices.getByRole("button", { name: `More for ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit Voice", exact: true });
  await edit.getByRole("textbox", { name: "Name", exact: true }).fill(`${name} Two`);
  await edit.getByRole("button", { name: "Save", exact: true }).click();
  await row.getByRole("button", { name: `Voice · ${name} Two` }).click();
  await voices.getByRole("button", { name: `More for ${name} Two`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  // Its clip stays in the draft, and still speaks.
  await expect(row.getByRole("button", { name: "Voice · Cloned" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "Text", exact: true }).fill(unique("Good morning"));
  const sent = page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/jobs",
  );
  await page.getByRole("button", { name: /^Generate/ }).click();
  expect((await sent).postDataJSON().request.references).toEqual([
    { id: clip, role: "reference", text: words },
  ]);
});

test("A starter voice joins the saved ones once picked @shared", async ({ page, request }) => {
  const row = await openSpeech(page);
  await row.getByRole("button", { name: /Default Voice/ }).click();
  const voices = page.getByRole("dialog", { name: "Voice", exact: true });
  await voices.getByRole("button", { name: "Irish Man", exact: true }).click();
  await expect(row.getByRole("button", { name: "Voice · Irish Man" })).toBeVisible();
  const saved = (await (await request.get("/api/voices")).json()) as {
    voices: { id: number; name: string }[];
    starters: string[];
  };
  expect(saved.starters).not.toContain("Irish Man");
  const irish = saved.voices.find((v) => v.name === "Irish Man")!;
  await request.delete(`/api/voices/${irish.id}`);
});

test("The speech composer's chip row holds still once it settles @shared", async ({ page }) => {
  const row = await openSpeech(page);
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

test("A video model whose card takes a song sends one from the gallery as its soundtrack @shared", async ({
  page,
  request,
}) => {
  const lyrics = unique("Tide song");
  const [song] = (
    await generate(request, { prompt: lyrics, instructions: "Folk" }, "done", {
      kind: "audio",
      model: "fixture-music",
    })
  ).results;
  await open(page, "/videos");
  await page
    .getByRole("textbox", { name: "Prompt", exact: true })
    .fill(unique("A harbour at dusk"));
  await page
    .getByRole("button", { name: /Fixture Video/ })
    .first()
    .click();
  const picker = page.getByRole("dialog", { name: "Model", exact: true });
  await picker
    .getByRole("textbox", { name: "Search Models", exact: true })
    .fill("Fixture Video Frames");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await page.getByRole("button", { name: "References", exact: true }).click();
  await page
    .getByRole("radiogroup", { name: "Reference Type" })
    .getByRole("radio", { name: /^Song/ })
    .click({ force: true });
  await page.getByRole("textbox", { name: "Search References", exact: true }).fill(lyrics);
  // The search settles on this song alone, as other specs make songs alongside.
  const songs = page
    .getByRole("group", { name: "Songs", exact: true })
    .locator("button[aria-pressed=false]");
  await expect(songs).toHaveCount(1);
  await songs.click();
  // The strip's thumb and the slot both preview it.
  await expect(
    page.getByRole("button", { name: "Preview Song", exact: true }).first(),
  ).toBeVisible();
  // It opens in the viewer with its waveform, as any other reference does.
  await page
    .getByRole("dialog", { name: "References", exact: true })
    .getByRole("button", { name: "Preview Song", exact: true })
    .click();
  const viewer = page.getByRole("dialog", { name: "Viewer", exact: true });
  await expect(viewer).toBeVisible();
  await expect(page.getByRole("slider", { name: "Position", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  const more = page
    .locator("[data-slot=stepper]", { hasText: "Song Starts At" })
    .getByRole("button", { name: "Increase", exact: true });
  await more.click();
  await more.click();
  await page.keyboard.press("Escape");
  const sent = page.waitForRequest(
    (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/jobs",
  );
  await page.getByRole("button", { name: /^Generate/ }).click();
  const body = (await sent).postDataJSON().request;
  expect(body.references).toEqual([{ id: song, role: "song" }]);
  // 2 s at the card's 23.976 frames a second.
  expect(body.guideFrame).toBe(48);
});
