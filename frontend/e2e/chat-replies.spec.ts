import { expect, test } from "./fixtures";
import { pick } from "./helpers";
import { createChat, log, openChat, say, withActions } from "./helpers-chat";

test("A reply's Make Images asks the assistant for pictures of it", async ({ page, request }) => {
  const chat = await createChat(request, "Pictures");
  await openChat(page, chat);
  await say(page, "fixture:reply A lighthouse at dusk.");
  const reply = await withActions(page, "A lighthouse at dusk.");
  await reply.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Make Images");
  await expect(log(page).getByText(/^Make images from this reply:/)).toBeVisible();
});

/** Seconds of 8 kHz 8-bit mono silence as a WAV file. */
function silence(seconds: number) {
  const samples = 8000 * seconds;
  const wav = Buffer.alloc(44 + samples, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples, 40);
  return wav;
}

test("A reply's Read Aloud plays it and Stop Reading ends it", async ({ page, request }) => {
  // The fake Radiance has no speech model, so the speech arrives here.
  await page.route("**/speech*", (route) =>
    route.fulfill({ body: silence(5), contentType: "audio/wav" }),
  );
  const chat = await createChat(request, "Aloud");
  await openChat(page, chat);
  await say(page, "fixture:reply Read me.");
  const reply = await withActions(page, "Read me.");
  const spoken = page.waitForRequest((r) => /\/messages\/\d+\/speech/.test(r.url()));
  await reply.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Read Aloud");
  await spoken;
  await reply.getByRole("button", { name: "More", exact: true }).click();
  await pick(page, "Stop Reading");
  await reply.getByRole("button", { name: "More", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Read Aloud" })).toBeVisible();
});

test("A reply that is only a number keeps the message's inset @shared", async ({
  page,
  request,
}) => {
  const chat = await createChat(request, "Number");
  await openChat(page, chat);
  await say(page, "fixture:reply 56.");
  const answer = log(page).getByText("56.", { exact: true });
  await expect(answer).toBeVisible();
  await expect(log(page).getByRole("listitem")).toHaveCount(0);
});
