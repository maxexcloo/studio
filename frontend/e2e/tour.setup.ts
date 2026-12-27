// Seeds what the tour shows beyond the shared seed, once, before any of its screens open.
import { mkdir, rm, writeFile } from "node:fs/promises";

import { chatRuns, generate, test as setup } from "./fixtures";
import { TOUR_DIR, type TourSeed } from "./tour";

setup("Seed the tour", async ({ request, seeded }) => {
  // A picture for each of `samples` but the chat's, named by a word of its prompt.
  const made: Record<string, number> = {};
  for (const [prompt, size = "1024x768"] of [
    ["A container port across flat water, muted tones"],
    ["A glass cup of black tea on a cafe table"],
    ["Dry desert hills under a streaked blue sky"],
    ["A striped beacon on a breakwater in calm water at dawn"],
    ["Rowboats moored side by side, seen from above"],
    ["A snowfield range under a wide blue sky"],
    ["Red gum blossom in morning light, macro"],
    ["A mug of coffee on weathered timber, from above"],
    ["A mountain ridge above a small lake at sunset"],
    ["A wooden bowl of dark grapes, still life"],
    ["Sand dunes in low light with long shadows"],
    ["A blue boathouse at the end of a long jetty", "768x1024"],
    ["A boardwalk down to the sea at sunset"],
    ["A snowy peak in alpenglow under a pink sky"],
    ["A white lighthouse with a red lantern room at dusk"],
  ] as [string, string?][])
    [made[prompt]] = (await generate(request, { prompt, size })).results;
  const [video] = (
    await generate(
      request,
      { prompt: "Lenticular clouds drifting over a range, time lapse" },
      "done",
      {
        kind: "video",
        model: "fixture-video",
      },
    )
  ).results;
  const [audio] = (
    await generate(
      request,
      { prompt: "A tour shanty, we sail till dawn", instructions: "Folk" },
      "done",
      { kind: "audio", model: "fixture-music" },
    )
  ).results;
  const compared = await request.post("/api/plugins/compare/comparisons", {
    data: { title: "Tour Harbours", mediaIds: seeded.media.slice(0, 2) },
  });
  await request.put(`/api/media/${seeded.media[0]}/verdict`, { data: { verdict: "star" } });
  const chat = await chatRuns(request, "Tour Lighthouses", [
    "A headland beacon in silhouette against a violet dusk",
  ]);
  const latest = (await (await request.get("/api/media?limit=1")).json()) as {
    items?: { id: number }[];
  };
  const tour: TourSeed = {
    audio: audio!,
    card: made["A blue boathouse at the end of a long jetty"]!,
    chat,
    morning: Object.values(made).slice(0, 10),
    comparison: ((await compared.json()) as { id: number }).id,
    image: made["A white lighthouse with a red lantern room at dusk"]!,
    lastMedia: latest.items?.[0]?.id ?? Math.max(...Object.values(made), video!, audio!),
    video: video!,
  };
  // A screen that has gone leaves no screenshot behind.
  await rm(TOUR_DIR, { force: true, recursive: true });
  await mkdir(TOUR_DIR, { recursive: true });
  await writeFile(`${TOUR_DIR}/seed.json`, JSON.stringify(tour));
});
