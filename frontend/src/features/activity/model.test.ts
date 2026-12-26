import { expect, test } from "vitest";

import type { StoreJob } from "../../api/types.gen";
import {
  bucketOf,
  entries,
  failure,
  groupSections,
  linePositions,
  placedBlock,
  placedRun,
  runJobTitle,
  runs,
  runState,
  runTitle,
  timeLeft,
  waitSeconds,
} from "./model.ts";

const job = (id: number, groupId: number, status: string, more: Partial<StoreJob> = {}) =>
  ({
    id,
    groupId,
    status,
    line: id,
    updatedAt: id,
    origin: "composer",
    ...more,
  }) as StoreJob;

test("runs separate running, waiting and failed sections, with failed newest first", () => {
  const ids = (jobs: StoreJob[]) => runs(jobs).map((run) => run.map((j) => j.id));
  expect(
    ids([
      job(1, 10, "failed"),
      job(2, 20, "queued"),
      job(3, 30, "failed", { updatedAt: 9 }),
      job(4, 10, "queued"),
      job(5, 40, "queued", { origin: "dream", line: 0 }),
      job(6, 50, "running"),
      job(7, 20, "failed"),
      job(8, 50, "queued"),
    ]),
  ).toEqual([[6], [2], [4], [8], [5], [3], [7], [1]]);
});

test("waitSeconds counts down waiting jobs behind active and earlier queued work per provider", () => {
  const times = { img: 30_000, vid: 60_000 };
  const active = [
    job(1, 1, "running", { model: "img", provider: "radiance", startedAt: 10_000 }),
    job(2, 2, "queued", { model: "img", provider: "radiance", line: 1 }),
    job(3, 3, "queued", { model: "vid", provider: "radiance", line: 2 }),
    job(4, 4, "queued", { model: "img", provider: "cloud", line: 3 }),
  ];
  const waits = waitSeconds(active, times, 20_000);
  // Running local job has 20s left -> job 2 waits ~20s, job 3 waits ~20s + 30s = 50s; cloud lane is free -> 0s.
  expect(waits.get(2)).toBe(20);
  expect(waits.get(3)).toBe(50);
  expect(waits.get(4)).toBe(0);
});

test("a run says what it is and its jobs what tells them apart", () => {
  const [dream, compare, upscale] = entries([
    job(1, 1, "queued", { kind: "video", origin: "dream", model: "h3" }),
    job(2, 1, "queued", { kind: "video", origin: "dream", model: "h3" }),
    job(3, 2, "queued", { origin: "composer", model: "a" }),
    job(4, 2, "queued", { origin: "composer", model: "b" }),
    job(5, 3, "queued", {
      origin: "chat",
      originDetail: "Harbours",
      model: "a",
      action: "upscale",
    }),
    job(6, 3, "queued", {
      origin: "chat",
      originDetail: "Harbours",
      model: "a",
      action: "upscale",
    }),
  ]);
  expect([runTitle(dream!), runTitle(compare!), runTitle(upscale!)]).toEqual([
    "Dream · 2 Videos",
    "Comparison",
    "Chat · Harbours · Upscale ×2",
  ]);
  expect(runJobTitle(dream!, dream!.jobs[1]!, "H3")).toBe("Video 2");
  expect(runJobTitle(compare!, compare!.jobs[1]!, "Model B")).toBe("Model B");
});

test("a running job shows one state", () => {
  expect(runState(0, 50, undefined, true)).toBe("Loading Model");
  expect(runState(0, 50)).toBe("Starting…");
  expect(runState(100, 50, undefined, false, "0:42")).toBe("Finishing · 0:42");
  expect(runState(99, 50, undefined, false, "0:42", "decoding")).toBe("Decoding · 0:42");
  expect(runState(99, 50, undefined, false, undefined, "encoding")).toBe("Encoding");
  expect(runState(40, 50, undefined, false, undefined, "sampling")).toBe("Step 20 of 50");
  expect(runState(86, 50, "About 10 s Left")).toBe("Step 43 of 50 · About 10 s Left");
});

test("time left waits for three steps and isn't stretched by a model's load, then reads one way", () => {
  const at = (progress: number, s: number) =>
    timeLeft(job(201, 200, "running", { progress }), s * 1000);
  expect(at(0, 0)).toBeUndefined();
  // A load reported as progress before the first step doesn't count toward the pace.
  expect(at(1, 1)).toBeUndefined();
  expect(at(10, 300)).toBeUndefined();
  expect(at(15, 305)).toBe("About 1 min Left");
  expect(at(91, 381)).toBe("About 10 s Left");
});

test("a retried failure leaves its run's count, and a finished job stays in it", () => {
  entries([job(101, 100, "failed", { model: "a" }), job(102, 100, "running", { model: "a" })]);
  const [run] = entries([job(103, 100, "queued", { model: "a" })]);
  expect([run!.done, run!.total]).toEqual([1, 2]);
});

test("a run counts the jobs that finished before the queue loaded", () => {
  const [run] = entries([job(203, 200, "running")], { 200: 2 });
  expect([run!.done, run!.total]).toEqual([2, 3]);
  expect(runJobTitle(run!, run!.jobs[0]!, "a")).toBe("Image 3");
});

test("waiting jobs are numbered in the server's line, a job just sent last", () => {
  const sent = [job(9, 90, "queued", { line: 1 }), job(8, 80, "queued", { line: 0 })];
  expect([...linePositions(sent)]).toEqual([
    [9, 1],
    [8, 2],
  ]);
});

test("failure explains common causes plainly without leaking raw provider errors", () => {
  expect(
    failure(
      job(1, 1, "failed", {
        kind: "video",
        error: "The provider refused this: Generated video rejected by content moderation.",
      }),
    ),
  ).toBe("Blocked by content moderation.");
  expect(
    failure(job(2, 2, "failed", { kind: "video", error: "cloud video ended with status expired" })),
  ).toBe("Timed out before this video finished. Try again or switch models.");
  expect(
    failure(job(3, 3, "failed", { kind: "video", error: "cloud video ended with status failed" })),
  ).toBe("The service failed to finish this video. Try again or switch models.");
  expect(
    failure(
      job(4, 4, "failed", { kind: "image", error: "no model 'kromafine' is served here (404)" }),
    ),
  ).toBe("That model isn't available right now. Try another model.");
  expect(
    failure(
      job(5, 5, "failed", {
        kind: "image",
        error: "The generator refused this run — check its settings",
      }),
    ),
  ).toBe("Prompt, size, reference or length isn't supported for this image.");
  expect(
    failure(job(6, 6, "failed", { kind: "image", error: "The model took too long to load" })),
  ).toBe("Timed out before this image finished. Try again or switch models.");
  expect(
    failure(
      job(7, 7, "failed", {
        kind: "image",
        error: "Out of memory — other models may hold it; try again shortly",
      }),
    ),
  ).toBe("Not enough memory right now. Try again shortly, or a smaller size.");
  expect(
    failure(job(8, 8, "failed", { kind: "image", error: "fixture image generation failed" })),
  ).toBe("Couldn't make this image.");
});

test("failure words what Radiance refuses by the setting it names", () => {
  const said = (error: string) => failure({ kind: "image", error });
  expect(said("Radiance returned HTTP 400: loras: no local adapter named 'ink-wash'")).toBe(
    "A LoRA in this request isn't installed.",
  );
  expect(
    said(
      "Radiance returned HTTP 400: loras: none of the adapters' modules is a module of this model",
    ),
  ).toBe("A LoRA in this request is made for another model.");
  expect(said("Not supported on this machine")).toBe(
    "This model can't run on this machine. Try another model.",
  );
  expect(said("Radiance returned HTTP 400: size: 640x480 is not a size this model makes")).toBe(
    "This model doesn't make that size. Try another size.",
  );
  expect(said("Radiance returned HTTP 400: num_inference_steps: must be at most 8")).toBe(
    "This model doesn't take that step count.",
  );
  expect(said("Radiance returned HTTP 400: guidance_scale: this model takes no guidance")).toBe(
    "This model doesn't take that guidance.",
  );
});

test("before its pace is known a running job counts down its model's usual time, and says how long it has run", () => {
  const started = job(301, 300, "running", { progress: 0, startedAt: 10_000 });
  expect(timeLeft(started, 30_000, 60_000)).toBe("About 40 s Left");
  expect(timeLeft(started, 90_000, 60_000)).toBeUndefined();
  expect(runState(50, 20, "About 40 s Left", false, "0:20")).toBe(
    "Step 10 of 20 · 0:20 · About 40 s Left",
  );
});

test("a composer run is named by what it makes, and its jobs by theirs where they differ", () => {
  const same = entries([
    job(401, 400, "queued", { title: "Harbour at dusk, calm" }),
    job(402, 400, "queued", { title: "Harbour at dusk, calm" }),
  ])[0]!;
  expect(runTitle(same)).toBe("Harbour at dusk · 2 Images");
  expect(runJobTitle(same, same.jobs[1]!, "Model")).toBe("Image 2");
  const varied = entries([
    job(411, 410, "queued", { title: "A fox" }),
    job(412, 410, "queued", { title: "An owl" }),
  ])[0]!;
  expect(runTitle(varied)).toBe("2 Images");
  expect(runJobTitle(varied, varied.jobs[1]!, "Model")).toBe("An owl");
  // A chat's run is headed by its chat, so each job reads what it makes, the same or not.
  const chat = entries([
    job(421, 420, "queued", { origin: "chat", originDetail: "Animals", title: "A fox, red" }),
    job(422, 420, "queued", { origin: "chat", originDetail: "Animals", title: "An owl" }),
  ])[0]!;
  expect(runTitle(chat)).toBe("Chat · Animals · 2 Images");
  expect(runJobTitle(chat, chat.jobs[0]!, "Model")).toBe("A fox");
  // A style named in a word doesn't stand for the picture.
  const styled = job(431, 430, "queued", {
    title: "Live-action, cinematic, a woman on a platform",
  });
  expect(runJobTitle(varied, styled, "Model")).toBe("a woman on a platform");
});

test("placedRun places a dragged run before the next waiting row rather than after a running run's tail", () => {
  // Run 10 has a running job (1) and a waiting job (5) at the back of the line; runs 20 and 30 wait in between.
  const jobs = [
    job(1, 10, "running"),
    job(2, 20, "queued", { line: 1 }),
    job(3, 30, "queued", { line: 2 }),
    job(5, 10, "queued", { line: 3 }),
  ];
  const base = entries(jobs);
  const waiting = linePositions(jobs);
  // base: [Running 10, Waiting 20, Waiting 30, Waiting 10]. Dragging run 30 above run 20 places it at position 0.
  const reordered = [base[0]!, base[2]!, base[1]!, base[3]!];
  expect(placedRun(reordered, waiting, base[2]!.id)).toEqual({ ids: [3], position: 0 });
  // Dragging run 20 below run 30 places it before run 10's tail job (position 1).
  expect(placedRun(reordered, waiting, base[1]!.id)).toEqual({ ids: [2], position: 1 });
});

test("groupSections separates Images, Videos, Upscales, Audio and Dream within each status section", () => {
  const jobs = [
    job(1, 10, "queued", { kind: "image", line: 1 }),
    job(2, 20, "queued", { kind: "video", line: 2 }),
    job(3, 30, "queued", { kind: "image", action: "upscale", line: 3 }),
    job(4, 40, "queued", { kind: "image", origin: "dream", line: 4 }),
    job(5, 50, "queued", { kind: "image", line: 5 }),
  ];
  expect(bucketOf(jobs[2]!)).toBe("upscale");
  expect(bucketOf(jobs[3]!)).toBe("dream");
  const [waitingSec] = groupSections(entries(jobs), Infinity);
  expect(waitingSec!.section).toBe("Waiting");
  expect(waitingSec!.buckets.map((b) => [b.label, b.waitingIds])).toEqual([
    ["Images", [1, 5]],
    ["Videos", [2]],
    ["Upscales", [3]],
    ["Dream", [4]],
  ]);
  // Moving the Videos bucket ahead of Images places job 2 at position 0.
  expect(placedBlock(linePositions(jobs), [2], { before: [1, 5] })).toEqual({
    ids: [2],
    position: 0,
  });
  // Moving job 5 ahead of job 1 inside Images places job 5 at position 0.
  expect(placedBlock(linePositions(jobs), [5], { before: [1] })).toEqual({
    ids: [5],
    position: 0,
  });
});
