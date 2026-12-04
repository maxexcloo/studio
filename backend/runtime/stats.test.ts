import assert from "node:assert/strict";
import test from "node:test";

import { Store, queuePriority } from "../domain/store.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";
import { runtimeDatabase } from "../persistence/runtime.ts";

const dataDir = temporaryFolder("studio-stats-");
process.env.STUDIO_DATA_DIR = dataDir;
const { galleryStats, profileStats } = await import("./stats.ts");

const done = (extra = {}) => ({ status: "done", type: "image", durationMs: 1000, ...extra });

test("counts finished images and videos, cloud jobs, and local runs' GPU time", () => {
  const stats = galleryStats([
    done({ timing: { runMs: 400 } }),
    done({ type: "video" }),
    done({ jobId: "grok-1", settings: { profileId: "grok-imagine" } }),
    done({ jobId: "grok-1", settings: { profileId: "grok-imagine" } }),
    { status: "failed", durationMs: 5000 },
  ]);
  assert.deepEqual(stats, { outputs: 4, images: 3, videos: 1, cloudJobs: 1, gpuMs: 1400 });
});

test("profile health uses queue outcomes while gallery outputs supply ratings and timings", async () => {
  const db = runtimeDatabase(dataDir);
  const store = new Store(db);
  const now = Date.now();
  const at = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const session = store.createSession("owner");
  const run = (
    profileId: string,
    status: import("../../shared/queue.ts").QueueStatus,
    daysAgo: number,
    {
      operation = "image",
      cleared,
      replacementJobId,
    }: {
      operation?: import("../../shared/queue.ts").GenerationOperation;
      cleared?: boolean;
      replacementJobId?: string;
    } = {},
  ) => {
    const job = store.enqueue(
      "owner",
      session.id,
      { profileId },
      operation,
      undefined,
      "worker:test",
      undefined,
      { priority: queuePriority.dream },
    );
    store.save({ ...job, status, cleared, replacementJobId });
    db.prepare("UPDATE studio_queue SET created_at = ? WHERE id = ?").run(at(daysAgo), job.id);
  };
  const output = (
    id: string,
    profileId: string,
    rating?: string,
    timing?: { queueMs: number; runMs: number },
    status = "done",
  ) => ({
    id,
    status,
    createdAt: at(1),
    settings: { profileId },
    rating,
    timing,
  });
  run("steady", "completed", 1);
  run("steady", "failed", 20);
  run("steady", "cancelled", 1);
  run("steady", "completed", 40);
  run("steady", "failed", 1, { operation: "upscale" });
  store.recordFinished("owner", session.id, { profileId: "steady" }, { outputs: [] });
  for (let index = 0; index < 5; index++)
    run("broken", index ? "failed" : "completed", index, { cleared: index > 0 });
  for (let index = 0; index < 3; index++) {
    run("recovered", "failed", 1, { replacementJobId: `retry-${index}` });
    run("recovered", "completed", 1);
  }
  const insert = db.prepare("INSERT INTO studio_gallery (key, value) VALUES (?, ?)");
  for (const item of [
    output("first", "steady", "liked", { queueMs: 400_000, runMs: 9000 }),
    output("second", "steady", "disliked", { queueMs: 0, runMs: 11000 }),
    output("third", "steady", undefined, undefined),
    output("failure", "broken", undefined, undefined, "failed"),
  ])
    insert.run(item.id, JSON.stringify(item));
  const stats = profileStats(store, now);
  assert.deepEqual(stats.steady, {
    runs: 2,
    failed: 1,
    liked: 1,
    rated: 2,
    lastAt: at(1),
    medianQueueMs: 400_000,
    medianRunMs: 11000,
    failing: false,
  });
  assert.deepEqual(stats.broken, {
    failing: true,
    failed: 4,
    lastAt: at(0),
    liked: 0,
    rated: 0,
    runs: 5,
  });
  assert.deepEqual(stats.recovered, {
    failing: false,
    failed: 0,
    lastAt: at(1),
    liked: 0,
    rated: 0,
    runs: 3,
  });
});
