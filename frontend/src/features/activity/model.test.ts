import { expect, test } from "vitest";

import type { StoreJob } from "../../api/types.gen";
import { queueState } from "../../data/fixtures.ts";
import {
  bucketOf,
  entries,
  groupSections,
  isHeld,
  linePositions,
  movableIds,
  origin,
  placedBlock,
  runJobTitle,
  runModels,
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

test("a run names its model, and a comparison those its listed jobs use, counted past two", () => {
  const named = (group: number, ...models: string[]) =>
    runModels(
      entries(models.map((model, i) => job(group + i, group, "queued", { model })))[0]!,
      (id) => id.toUpperCase(),
    );
  expect(named(9100, "a", "a")).toBe("A");
  expect(named(9200, "a", "b", "a")).toBe("A, B");
  expect(named(9300, "a", "b", "c")).toBe("3 Models");
});

test("runs keep their running and waiting jobs together, failures apart and newest first", () => {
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
  ).toEqual([[6, 8], [2], [4], [5], [3], [7], [1]]);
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

test("nothing waiting behind work stuck for a card says when it starts, unless another job runs beside it", () => {
  const local = { model: "img", provider: "radiance" } as const;
  const stuck = job(1, 1, "running", { ...local, waiting: "Waiting for a Graphics Card" });
  const waiting = [job(2, 2, "queued", local), job(3, 3, "queued", { provider: "cloud" })];
  expect([...waitSeconds([stuck, ...waiting], {}, 0).keys()]).toEqual([3]);
  const beside = job(4, 4, "running", { ...local, startedAt: 1 });
  expect([...waitSeconds([stuck, beside, ...waiting], {}, 0).keys()]).toEqual([2, 3]);
});

test("a run's titles drop the opening words its neighbours share", () => {
  const titles = [
    "A candid 35mm film photograph of a baker, flour in the air",
    "A 35mm film photograph of a tailor at work",
    "A 35mm film photograph of a cooper",
    "Rain on a tin roof",
  ];
  const [run] = entries(titles.map((title, i) => job(501 + i, 500, "queued", { title })));
  expect(run!.jobs.map((j) => runJobTitle(run!, j, "Model"))).toEqual([
    "A candid 35mm film photograph of a baker",
    "Tailor at work",
    "Cooper",
    "Rain on a tin roof",
  ]);
});

test("a repair says it came from Fix This, and the composer's other work nothing", () => {
  const originDetail = "Fix This · Six fingers";
  expect(origin(job(1, 1, "queued", { origin: "composer", originDetail }))).toBe(originDetail);
  expect(origin(job(2, 2, "queued", { origin: "composer" }))).toBe("");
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
    "2 Videos",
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

test("an audio run counts audio clips", () => {
  const run = entries([
    job(461, 460, "queued", { kind: "audio", title: "Rain on a tin roof" }),
    job(462, 460, "queued", { kind: "audio", title: "Rain on a tin roof" }),
  ])[0]!;
  expect(runTitle(run)).toBe("Rain on a tin roof · 2 Audio Clips");
  expect(runJobTitle(run, run.jobs[1]!, "Model")).toBe("Audio Clip 2");
});

test("a run whose job switched model after a failure is no comparison", () => {
  const switched = { model: "b", fallback: "Switched from A after a failure" };
  const run = entries([
    job(441, 440, "failed", { kind: "video", model: "a" }),
    job(442, 440, "failed", { kind: "video", ...switched }),
  ])[0]!;
  expect([run.comparison, run.model, runTitle(run)]).toEqual([false, "a", "2 Videos"]);
  const asked = entries([
    job(451, 450, "failed", { model: "a" }),
    job(452, 450, "failed", { model: "b" }),
  ])[0]!;
  expect(asked.comparison).toBe(true);
});

test("movableIds lists waiting rows as their buckets show them", () => {
  const jobs = [
    job(1, 10, "running"),
    job(2, 20, "queued", { kind: "image", line: 1 }),
    job(3, 30, "queued", { kind: "video", line: 2 }),
    job(4, 40, "queued", { kind: "image", line: 3 }),
    job(5, 50, "queued", { origin: "dream", line: 4 }),
  ];
  expect(movableIds(entries(jobs))).toEqual(["Active 20", "Active 40", "Active 30", "Active 50"]);
});

test("groupSections counts every job, laying out only those asked for", () => {
  const jobs = [1, 2, 3].map((id) => job(id, id * 10, "failed"));
  const [failed] = groupSections(entries(jobs), Infinity, 1);
  expect([failed!.jobs, failed!.buckets[0]!.jobs]).toEqual([3, 3]);
  expect(failed!.buckets[0]!.blocks).toHaveLength(1);
});

test("a run under Running counts its waiting jobs in Waiting, which move with its kind", () => {
  const [running, waiting] = groupSections(
    entries([
      job(601, 600, "running"),
      job(602, 600, "queued", { line: 1 }),
      job(603, 603, "queued", { line: 2 }),
    ]),
    Infinity,
  );
  expect([running!.jobs, waiting!.jobs]).toEqual([1, 2]);
  expect(running!.buckets[0]!.blocks[0]!.entry.jobs).toHaveLength(2);
  expect(waiting!.buckets.map((b) => [b.jobs, b.waitingIds])).toEqual([[2, [602, 603]]]);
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

test("a chat's run on several models is a row for each model, apart from Dream's", () => {
  const models = ["a", "b", "c", "d", "e"];
  const chat = models.flatMap((model, m) =>
    Array.from({ length: 10 }, (_, i) =>
      job(700 + m * 10 + i, 700 + m * 10, "queued", {
        origin: "chat",
        originDetail: "Animals",
        setTitle: "Bush Animals",
        model,
        title: `Animal ${i}`,
      }),
    ),
  );
  const rows = entries([...chat, job(790, 790, "queued", { origin: "dream", model: "a" })]);
  expect(rows.map((e) => [e.model, e.total, e.comparison, e.bucket])).toEqual([
    ...models.map((model) => [model, 10, false, "image"]),
    ["a", 1, false, "dream"],
  ]);
  expect(runTitle(rows[0]!)).toBe("Chat · Animals · Bush Animals · 10 Images");
  expect(movableIds(rows)).toEqual(rows.map((e) => e.id));
});

test("Dream's pause for every account holds only Dream's jobs, which delay nothing behind them", () => {
  const state = queueState({ dreamHeld: true });
  const waiting = [
    job(1, 1, "queued", { origin: "dream", provider: "radiance", model: "img", line: 1 }),
    job(2, 2, "queued", { provider: "radiance", model: "img", line: 2 }),
  ];
  expect(waiting.map((j) => isHeld(j, state))).toEqual([true, false]);
  expect(isHeld(waiting[0]!, queueState({}))).toBe(false);
  expect(waitSeconds(waiting, { img: 30_000 }, 0, (j) => isHeld(j, state)).get(2)).toBe(0);
});
