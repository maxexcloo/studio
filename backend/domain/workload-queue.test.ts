import assert from "node:assert/strict";
import test from "node:test";

import { pausedReason } from "../../shared/queue.ts";
import { openDatabase } from "../persistence/runtime.ts";
import { GenerationQueue, type QueueAdapter } from "./queue.ts";
import { Store, everyone, queuePriority } from "./store.ts";
import { workloadQueue } from "./workload-queue.ts";

function fixture() {
  const store = new Store(openDatabase(":memory:"));
  const settled: string[] = [];
  const adapter: QueueAdapter = {
    submit: async () => ({ status: "running" }),
    observe: async () => undefined,
    // Radiance can't stop accepted work; it finishes or ends with a restart.
    cancel: async () => undefined,
    saveOutputs: async () => undefined,
    settled: async (job) => {
      settled.push(`${job.id} ${job.status}`);
    },
  };
  const session = store.createSession("artist").id;
  const job = (id: string, worker: string, patch: Record<string, unknown> = {}) => {
    const queued = store.enqueue(
      "artist",
      session,
      { prompt: `Prompt ${id}` },
      "image",
      undefined,
      `worker:${worker}`,
      id,
    );
    return Object.keys(patch).length ? store.save({ ...queued, ...patch }) : queued;
  };
  const released: string[] = [];
  const leases = new Map(
    ["queued", "running", "gone", "admitting"].map((id) => [
      id,
      { release: () => released.push(id) },
    ]),
  );
  const admitting = new Set(["admitting"]);
  const ended: string[] = [];
  // The queue takes in the work already accepted when it starts.
  const work = () =>
    workloadQueue({
      queue: new GenerationQueue(store, adapter),
      leases,
      admitting,
      workloads: (item) => [String(item.backend)],
      endRun: (item, status) => ended.push(`${item.id} ${status}`),
    });
  return { store, job, work, leases, released, settled, ended };
}

test("Settings › Workers lists a workload's accepted work, drops stale leases and ends work after a forced restart", async () => {
  const { store, job, work: start, leases, released, settled, ended } = fixture();
  job("queued", "radiance");
  job("admitting", "radiance", { status: "waiting" });
  job("running", "radiance", { status: "running", providerJobId: "radiance-running" });
  job("cancelling", "radiance", { status: "running", cancelRequested: true });
  job("saving", "radiance", { status: "saving" });
  job("elsewhere", "comfyui", { status: "running" });
  const work = start();
  const load = work.load(["radiance"]).radiance;
  assert.deepEqual(
    load.jobs.map((item) => [item.id, item.status, item.title, item.cancelling ?? false]),
    [
      ["running", "running", "Prompt running", false],
      ["cancelling", "running", "Prompt cancelling", true],
      ["saving", "saving", "Prompt saving", false],
      ["queued", "queued", "Prompt queued", false],
      ["admitting", "waiting", "Prompt admitting", false],
    ],
  );
  assert.equal(load.queued, 2);
  assert.deepEqual([work.waitingTier("radiance"), work.waitingTier("comfyui")], [0, Infinity]);
  // A lease for work not yet accepted, or for a job gone from the queue, holds nothing back.
  work.releaseStale();
  assert.deepEqual(released, ["queued", "gone"]);
  assert.deepEqual([...leases.keys()], ["running", "admitting"]);
  await work.end("radiance");
  assert.deepEqual(ended, ["running failed", "cancelling cancelled"]);
  assert.deepEqual(settled, ["running failed", "cancelling cancelled"]);
  const failed = store.job("artist", "running")!;
  assert.equal(failed.reason, "Its worker was restarted while it ran.");
  assert.equal(store.job("artist", "saving")!.status, "saving");
  assert.equal(store.job("artist", "elsewhere")!.status, "running");
});

test("Cancel Queue cancels queued work at once and asks running work to stop", async () => {
  const { store, job, work, settled } = fixture();
  job("queued", "radiance");
  job("running", "radiance", { status: "running", providerJobId: "radiance-running" });
  job("elsewhere", "comfyui");
  assert.deepEqual(await work().cancel("radiance"), { cancelled: 1, cancelling: 1 });
  assert.equal(store.job("artist", "queued")!.status, "cancelled");
  const running = store.job("artist", "running")!;
  assert.deepEqual([running.status, running.cancelRequested], ["running", true]);
  assert.equal(store.job("artist", "elsewhere")!.status, "queued");
  assert.deepEqual(settled, ["queued cancelled"]);
});

test("swap priority follows pause and resume before the next queue tick updates display reasons", (t) => {
  const { store, job, work } = fixture();
  t.after(() => store.close());
  job("manual", "radiance", { reason: pausedReason });
  const other = store.createSession("other");
  store.enqueue("other", other.id, {}, "image", undefined, "worker:radiance", undefined, {
    priority: queuePriority.mcp,
  });
  const queue = work();
  assert.equal(queue.waitingTier("radiance"), queuePriority.manual);
  store.setPaused("artist", true);
  assert.equal(queue.waitingTier("radiance"), queuePriority.mcp);
  store.setPaused(everyone, true);
  assert.equal(queue.waitingTier("radiance"), Infinity);
  store.setPaused(everyone, false);
  store.setPaused("artist", false);
  assert.equal(queue.waitingTier("radiance"), queuePriority.manual);

  const dream = job("dream", "comfyui", {
    input: { model: "model" },
    priority: queuePriority.dream,
  });
  assert.equal(queue.waitingTier("comfyui"), Infinity);
  assert.equal(
    queue.waitingSince("comfyui", queuePriority.dream, { includeModelWait: true }),
    Date.parse(dream.createdAt),
  );
  assert.equal(queue.waitingSince("comfyui", queuePriority.manual), Infinity);
  assert.equal(queue.waitingTier("comfyui", { includeModelWait: true }), queuePriority.dream);
  assert.equal(
    queue.waitingTier("comfyui", { includeModelWait: true, foregroundOnly: true }),
    Infinity,
  );
  assert.equal(queue.waitingTier("radiance", { foregroundOnly: true }), queuePriority.manual);
  store.setPaused("artist", true);
  assert.equal(queue.waitingTier("comfyui", { includeModelWait: true }), Infinity);
});

test("an explicit retry waits for pending memory recovery and is kept after it", (t) => {
  const { store, job, work } = fixture();
  t.after(() => store.close());
  const reason = "Radiance: startup failed with out of memory";
  const failed = job("failed", "radiance", { status: "failed", memoryRecovery: reason });
  const queue = new GenerationQueue(store, {} as QueueAdapter);
  const replacement = queue.retry(failed.ownerId, failed.id, true);
  assert.ok(replacement);
  assert.equal(store.job(failed.ownerId, failed.id)?.cleared, true);
  const workloads = work();
  assert.equal(workloads.memoryFailure?.("radiance"), reason);
  workloads.retryMemoryFailures?.("radiance");
  assert.equal(workloads.memoryFailure?.("radiance"), undefined);
  assert.deepEqual(
    store.openJobs(failed.ownerId).map(({ id }) => id),
    [replacement.id],
  );
});
