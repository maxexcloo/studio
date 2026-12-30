// Seeds what the tour shows beyond the shared seed, once, before any of its screens open.
import { mkdir, writeFile } from "node:fs/promises";

import type { StoryboardStoryboard } from "../src/api/types.gen";
import { chatRuns, expect, generate, test as setup, until } from "./fixtures";
import { TOUR_DIR, TOUR_SESSION, type TourSeed } from "./tour";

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
  const storyboard = await request.post("/api/plugins/storyboard/storyboards", {
    data: {
      title: "The Last Ferry",
      brief: "A ferry leaves the harbour at dawn, and the town wakes behind it.",
      shots: [
        { prompt: "A ferry waits at a stone pier before sunrise", camera: "Wide, still" },
        { prompt: "The ramp lifts as gulls scatter", camera: "Slow push in", seconds: 4 },
        { prompt: "The harbour shrinks behind the wake", camera: "From the stern", seconds: 8 },
      ],
    },
  });
  const board = `/api/plugins/storyboard/storyboards/${((await storyboard.json()) as { id: number }).id}`;
  await request.post(`${board}/stills`, { data: {} });
  // One still approved and the rest to review.
  const drawn = await until(
    async () => (await (await request.get(board)).json()) as StoryboardStoryboard,
    (b) => !!b.shots?.every((s) => s.still && !s.job),
  );
  await request.put(`${board}/approval`, { data: { stills: [drawn.shots![0]!.still!.id] } });
  await request.put(`/api/media/${seeded.media[0]}/verdict`, { data: { verdict: "star" } });
  const chat = await chatRuns(request, "Tour Lighthouses", [
    "A headland beacon in silhouette against a violet dusk",
  ]);
  // The composer's AI Tools asks for these as it opens; asked for here, Performance lists their jobs
  // whichever screens have been shown.
  const ideas = await request.post("/api/plugins/taste/prompts", {
    data: {
      model: "fixture-chat",
      generationModel: "fixture-image",
      referenceIds: [],
      offered: [],
    },
  });
  expect(ideas.ok(), await ideas.text()).toBe(true);
  const performance = await until(
    async () =>
      (await (await request.get("/api/admin/performance?days=30")).json()) as {
        models?: { kind: string }[] | null;
      },
    ({ models }) =>
      ["ideas", "ideas-prompt"].every((kind) => models?.some((model) => model.kind === kind)),
  );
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
    performance,
    storyboard: drawn.id,
    video: video!,
  };
  await mkdir(TOUR_DIR, { recursive: true });
  await writeFile(`${TOUR_DIR}/seed.json`, JSON.stringify(tour));
  await request.storageState({ path: TOUR_SESSION });
});
