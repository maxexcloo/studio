// Seeds what the tour shows beyond the shared seed, once, before any of its screens open.
import { mkdir, rm, writeFile } from "node:fs/promises";

import { chatRuns, generate, test as setup, upload } from "./fixtures";
import { TOUR_DIR, type TourSeed } from "./tour";

setup("Seed the tour", async ({ request, seeded }) => {
  // Shapes enough to fill a gallery row or two on desktop.
  for (const [prompt, size] of [
    ["A tour jetty at low tide", "768x1024"],
    ["A tour ridge under cloud", "1024x1024"],
    ["A tour market at night", "1280x720"],
  ])
    await generate(request, { prompt, count: 4, size });
  // Uploads in colours and shapes of their own, as the fake Radiance draws one picture.
  for (const [name, colour, size] of [
    ["Tour Slate.png", [71, 85, 105], [768, 1024]],
    ["Tour Sand.png", [214, 190, 150], [1024, 768]],
    ["Tour Moss.png", [96, 125, 84], [1024, 1024]],
    ["Tour Clay.png", [176, 104, 80], [768, 1024]],
    ["Tour Sky.png", [125, 170, 205], [1280, 720]],
    ["Tour Plum.png", [110, 78, 120], [1024, 1024]],
    ["Tour Wheat.png", [226, 200, 120], [1024, 768]],
    ["Tour Teal.png", [52, 122, 128], [768, 1024]],
  ] as const)
    await upload(request, name, [...colour], [...size]);
  const [video] = (
    await generate(request, { prompt: "A tour kite over dunes" }, "done", {
      kind: "video",
      model: "fixture-video",
    })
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
  const tour: TourSeed = {
    audio: audio!,
    chat: await chatRuns(request, "Tour Lighthouses", ["A tour lighthouse at dusk"]),
    comparison: ((await compared.json()) as { id: number }).id,
    video: video!,
  };
  // A screen that has gone leaves no screenshot behind.
  await rm(TOUR_DIR, { force: true, recursive: true });
  await mkdir(TOUR_DIR, { recursive: true });
  await writeFile(`${TOUR_DIR}/seed.json`, JSON.stringify(tour));
});
