import assert from "node:assert/strict";
import test from "node:test";

import { fakeKubernetes } from "../fixtures/fake-kubernetes.ts";
import { RuntimeController, type RuntimeStore, type Workload } from "./controller.ts";
import { KubernetesEngine } from "./kubernetes.ts";

const workload = (
  id: string,
  kind: Workload["kind"],
  namespace: string,
  gpus = 1,
  pool = "gpu",
): Workload => ({
  id,
  label: id[0].toUpperCase() + id.slice(1),
  kind,
  namespace,
  deployment: id,
  pool,
  gpus,
  url: `http://${id}.invalid`,
});
const workloads = [
  workload("image", "image", "comfyui"),
  workload("video", "video", "comfyui-video"),
  workload("video-tp2", "video", "comfyui-video", 2),
  // Workloads that also serve local text.
  { ...workload("text", "image", "text"), capabilities: ["image", "text"] },
  { ...workload("gaming", "image", "text", 1, "gaming"), capabilities: ["image", "text"] },
];

const radiance: Workload = {
  ...workload("radiance", "image", "radiance", 2),
  backend: "radiance",
};

function fixture(
  running: string[],
  {
    store,
    withRadiance = false,
    onDemand = false,
  }: {
    store?: RuntimeStore;
    withRadiance?: boolean;
    onDemand?: boolean;
  } = {},
) {
  const workers = onDemand
    ? workloads.map((item) => (item.id === "image" ? { ...item, backend: "seedvr2" } : item))
    : workloads;
  const configured = withRadiance ? [...workers, radiance] : workers;
  const kube = fakeKubernetes(
    configured.map((item) => ({
      namespace: item.namespace,
      name: item.deployment,
      replicas: running.includes(item.id) ? 1 : 0,
    })),
  );
  let clock = Date.parse("2026-10-27T00:00:00Z");
  const radianceBusy = { value: false };
  const controller = new RuntimeController({
    engine: new KubernetesEngine(kube.request),
    workloads: configured,
    pools: { gpu: 2, gaming: 1 },
    ...(store ? { store } : {}),
    now: () => clock,
    // Each poll lets the fake cluster move one step and the test act in between.
    sleep: async (ms) => {
      clock += ms;
      kube.tick();
      await new Promise((resolve) => setImmediate(resolve));
    },
    timeouts: { drain: 60 * 60_000, stop: 60_000, start: 60_000 },
    // A fake Radiance's live view: busy while it serves text Studio doesn't admit.
    radianceIdle: async () => !radianceBusy.value,
  });
  return { kube, controller, advance: (ms: number) => (clock += ms), radianceBusy };
}

/** A store a test can read, which a controller "lost in a restart" no longer writes. */
function sharedStore() {
  let saved: unknown;
  return (writes = () => true): RuntimeStore => ({
    read: () => (saved ? structuredClone(saved) : undefined) as never,
    write: (record) => {
      if (writes()) saved = structuredClone(record);
    },
  });
}
const placeByHand = async (controller: RuntimeController, ids: string[]) => {
  const preview = await controller.preview(ids);
  await controller.apply(ids, preview.signature, "account:admin");
  await controller.settled;
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("status reports phases, GPU use and why a pod is not ready", async () => {
  const { kube, controller } = fixture(["image", "text"]);
  kube.deployments.get("text/gaming")!.unschedulable =
    "0/3 nodes are available: cannot allocate all claims.";
  kube.deployments.get("text/gaming")!.replicas = 1;
  kube.tick();
  kube.denied.add("comfyui-video");
  const status = await controller.observe();
  assert.deepEqual(status.pools, [
    { id: "gpu", capacity: 2, used: 2 },
    { id: "gaming", capacity: 1, used: 1 },
  ]);
  const phases = Object.fromEntries(status.workloads.map((item) => [item.id, item.phase]));
  assert.deepEqual(phases, {
    image: "running",
    video: "unknown",
    "video-tp2": "unknown",
    text: "running",
    gaming: "starting",
  });
  assert.match(
    status.workloads.find((item) => item.id === "gaming")!.reason!,
    /^Waiting for a GPU: 0\/3 nodes are available/,
  );
  assert.match(
    status.workloads.find((item) => item.id === "video")!.reason!,
    /may not read comfyui-video\/video; apply Studio's runtime role in comfyui-video/,
  );
});

test("a two-GPU start stops both holders and waits for their pods to go before scaling up", async () => {
  const { kube, controller } = fixture(["image", "text", "gaming"]);
  const preview = await controller.preview(["video-tp2", "gaming"]);
  assert.deepEqual(
    { stop: preview.stop, start: preview.start, keep: preview.keep },
    { stop: ["image", "text"], start: ["video-tp2"], keep: ["gaming"] },
  );
  const operation = await controller.apply(
    ["video-tp2", "gaming"],
    preview.signature,
    "account:admin",
  );
  assert.equal(operation.status, "running");
  await controller.settled;
  assert.deepEqual(kube.log, [
    "scale comfyui/image 0",
    "scale text/text 0",
    "gone comfyui/image",
    "gone text/text",
    "scale comfyui-video/video-tp2 1",
  ]);
  const recorded = controller.operation(operation.id);
  assert.equal(recorded.status, "completed");
  assert.equal(recorded.requestedBy, "account:admin");
  assert.deepEqual(recorded.before, ["image", "text", "gaming"]);
  assert.deepEqual(recorded.after, ["video-tp2", "gaming"]);
  assert.ok(recorded.finishedAt! > recorded.startedAt);
  assert.ok(
    recorded.steps.some((step) =>
      /Waiting for Image, Text to release their GPUs/.test(step.message),
    ),
  );
});

test("previews are complete, checked against capacity and stale signatures are refused", async () => {
  const { kube, controller } = fixture(["image"]);
  await assert.rejects(
    controller.preview(["video-tp2", "text"]),
    /gpu pool has 2 GPUs; this placement needs 3/,
  );
  await assert.rejects(controller.preview(["missing"]), /missing is not a configured workload/);
  const preview = await controller.preview(["image", "text"]);
  kube.deployments.get("comfyui-video/video")!.replicas = 1;
  kube.tick();
  await assert.rejects(controller.apply(["image", "text"], preview.signature, "local"), {
    status: 409,
    message: /changed since this preview/,
  });
  assert.deepEqual(kube.log, []);
});

test("one change at a time: a second apply or restart is refused while one runs", async () => {
  const { controller } = fixture(["image"]);
  const lease = await controller.acquire("image");
  const preview = await controller.preview(["text"]);
  await controller.apply(["text"], preview.signature, "local");
  await assert.rejects(controller.apply(["text"], preview.signature, "local"), {
    status: 409,
    message: /Another runtime change is running/,
  });
  await assert.rejects(controller.restart("image", "local"), /Another runtime change is running/);
  lease.release();
  await controller.settled;
});

test("accepted work drains before its workload stops, and new work on it waits", async () => {
  const { kube, controller } = fixture(["image", "video"]);
  const lease = await controller.acquire("image");
  const preview = await controller.preview(["text", "video"]);
  const operation = await controller.apply(["text", "video"], preview.signature, "local");
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(
    controller.operation(operation.id).progress,
    /Waiting for 1 accepted operation on Image/,
  );
  await assert.rejects(
    controller.acquire("image"),
    /Waiting for the runtime change to finish before using Image/,
  );
  // Independent work keeps running during the change.
  (await controller.acquire("video")).release();
  assert.deepEqual(kube.log, []);
  lease.release();
  await controller.settled;
  assert.deepEqual(kube.log.slice(0, 3), [
    "scale comfyui/image 0",
    "gone comfyui/image",
    "scale text/text 1",
  ]);
  (await controller.acquire("text")).release();
});

test("a start that cannot get its GPU fails with Kubernetes' reason and frees admission", async () => {
  const { kube, controller } = fixture(["image"]);
  kube.deployments.get("text/gaming")!.unschedulable =
    "0/3 nodes are available: 1 Insufficient GPU.";
  const preview = await controller.preview(["image", "gaming"]);
  const operation = await controller.apply(["image", "gaming"], preview.signature, "local");
  await controller.settled;
  const failed = controller.operation(operation.id);
  assert.equal(failed.status, "failed");
  assert.match(
    failed.error!,
    /^Waiting for Gaming: Waiting for a GPU: 0\/3 nodes are available: 1 Insufficient GPU\. Gave up after 1 minute\.$/,
  );
  (await controller.acquire("image")).release();
});

test("restart scales to zero, waits for the pod to go and scales back; a stopped workload is refused", async () => {
  const { kube, controller } = fixture(["text"]);
  await assert.rejects(controller.restart("image", "local"), /Image is not running/);
  const operation = await controller.restart("text", "control-mcp");
  await controller.settled;
  assert.deepEqual(kube.log, ["scale text/text 0", "gone text/text", "scale text/text 1"]);
  const recorded = controller.operation(operation.id);
  assert.equal(recorded.type, "restart");
  assert.equal(recorded.status, "completed");
  assert.deepEqual(recorded.after, ["text"]);
});

test("generation waits on a stopped workload and starts nothing", async () => {
  const { kube, controller } = fixture(["image", "video"]);
  await assert.rejects(controller.acquire("video-tp2"), {
    status: 503,
    message: "Waiting for Video-tp2 — approve its placement in Settings › Workers or MCP.",
  });
  await assert.rejects(controller.acquire("text"), /Waiting for Text — approve its placement/);
  await controller.reconcile();
  assert.deepEqual(kube.log, []);
  assert.deepEqual((await controller.observe()).history, []);
  assert.deepEqual([...(await controller.parked())], ["video-tp2", "text", "gaming"]);
  // Two-GPU video and one-GPU video share an address; whichever runs serves it.
  (await controller.acquire(["video-tp2", "video"])).release();
});

test("a change doesn't wait on work for a workload without pods, and an administrator can stop it", async () => {
  const { kube, controller } = fixture(["image", "video"]);
  controller.retain("image");
  // Something outside Studio scales the workload down, leaving its recovered lease behind.
  kube.deployments.get("comfyui/image")!.replicas = 0;
  for (const pod of kube.deployments.get("comfyui/image")!.pods) pod.deleting = true;
  kube.tick();
  kube.log.length = 0;
  const lease = await controller.acquire("video");
  const preview = await controller.preview(["text"]);
  const operation = await controller.apply(["text"], preview.signature, "local");
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(controller.operation(operation.id).progress, /accepted operation on Video/);
  controller.cancel(operation.id, "account:admin");
  await controller.settled;
  const stopped = controller.operation(operation.id);
  assert.equal(stopped.error, "Cancelled by account:admin.");
  assert.deepEqual(kube.log, []);
  // The cancelled target isn't restored as if it had been stopped outside Studio.
  await controller.reconcile();
  assert.equal((await controller.observe()).history.length, 1);
  assert.throws(() => controller.cancel(operation.id, "account:admin"), /no longer running/);
  lease.release();
});

test("an administrator's apply can stop a workload serving text for media", async () => {
  const { kube, controller } = fixture(["text"]);
  const preview = await controller.preview(["video-tp2"]);
  assert.deepEqual(preview.stop, ["text"]);
  await controller.apply(["video-tp2"], preview.signature, "account:admin");
  await controller.settled;
  assert.deepEqual(kube.log, [
    "scale text/text 0",
    "gone text/text",
    "scale comfyui-video/video-tp2 1",
  ]);
  (await controller.acquire("video-tp2")).release();
});

test("an explicit start uses a free GPU, else names what it stops", async () => {
  const { kube, controller } = fixture(["image", "text"]);
  const preview = await controller.previewStart(["video-tp2"]);
  assert.deepEqual(
    [preview.target, preview.stop, preview.start],
    [["video-tp2"], ["image", "text"], ["video-tp2"]],
  );
  assert.deepEqual((await controller.previewStart(["gaming"])).stop, []);
  // A running candidate needs nothing; otherwise the first that fits beside what runs starts.
  assert.deepEqual((await controller.previewStart(["gaming", "text"])).start, []);
  const media = fixture(["image", "video"]).controller;
  const replace = await media.previewStart(["text"]);
  assert.deepEqual([replace.stop, replace.start], [["image"], ["text"]]);
  const free = fixture(["image"]).controller;
  const fits = await free.previewStart(["video-tp2", "video"]);
  assert.deepEqual([fits.stop, fits.start], [[], ["video"]]);
  await assert.rejects(controller.previewStart([]), { status: 400 });
  assert.deepEqual(kube.log, []);
});

test("a deployment reset outside Studio shows as drift and is restored", async () => {
  const { kube, controller } = fixture(["image"]);
  const preview = await controller.preview(["image", "text"]);
  await controller.apply(["image", "text"], preview.signature, "local");
  await controller.settled;
  // A Flux upgrade forces replicas to 0.
  kube.deployments.get("text/text")!.replicas = 0;
  for (const pod of kube.deployments.get("text/text")!.pods) pod.deleting = true;
  kube.tick();
  const status = await controller.observe();
  assert.equal(
    status.workloads.find((item) => item.id === "text")!.reason,
    "Stopped outside Studio; its last placement had it running.",
  );
  await controller.reconcile();
  await controller.settled;
  assert.equal(kube.log.at(-1), "scale text/text 1");
  assert.equal(status.history.length, 1);
  assert.equal(
    (await controller.observe()).history[0].requestedBy,
    "restoring the last placement after an outside stop",
  );
});

test("work queued after an outside stop waits while the whole placement is restored", async () => {
  const { kube, controller } = fixture(["image"]);
  const preview = await controller.preview(["image", "video"]);
  await controller.apply(["image", "video"], preview.signature, "local");
  await controller.settled;
  // A release upgrades the worker chart, which forces both to 0 before reconcile runs.
  for (const id of ["comfyui/image", "comfyui-video/video"]) {
    kube.deployments.get(id)!.replicas = 0;
    for (const pod of kube.deployments.get(id)!.pods) pod.deleting = true;
  }
  kube.tick();
  await assert.rejects(controller.acquire("video"), {
    message: "Video stopped outside Studio; Studio restores it once its GPUs are free.",
  });
  await controller.reconcile();
  await controller.settled;
  const [restored] = (await controller.observe()).history;
  assert.deepEqual([restored.target, restored.stop], [["image", "video"], []]);
  (await controller.acquire("video")).release();
});

test("history survives a restart and a change cut short is marked interrupted", async () => {
  let saved: unknown;
  const store: RuntimeStore = {
    read: () => (saved ? structuredClone(saved) : undefined) as never,
    write: (record) => (saved = structuredClone(record)),
  };
  const first = fixture(["image"], { store });
  const lease = await first.controller.acquire("image");
  const preview = await first.controller.preview(["text"]);
  const operation = await first.controller.apply(["text"], preview.signature, "local");
  // Studio restarts while the change waits for accepted work.
  const second = fixture(["image"], { store });
  const recorded = second.controller.operation(operation.id);
  assert.equal(recorded.status, "interrupted");
  assert.equal(recorded.error, "Studio restarted during this change.");
  assert.deepEqual(recorded.before, ["image"]);
  assert.deepEqual(recorded.target, ["text"]);
  // It stopped nothing, so the placement is still what ran.
  await second.controller.reconcile();
  assert.equal((await second.controller.observe()).history.length, 1);
  lease.release();
  await first.controller.settled;
});

test("queued ComfyUI work waits for approved placement while Radiance stays running", async () => {
  const { kube, controller, advance } = fixture(["radiance"], { withRadiance: true });
  await placeByHand(controller, ["radiance"]);
  const lease = await controller.acquire("radiance");
  try {
    await assert.rejects(controller.acquire("image"), /approve its placement in Settings/);
    advance(120_000);
    await controller.swapOnDemand();
    assert.equal((await controller.observe()).operation, undefined);
    assert.ok(controller.keepsWaitingWork(workloads[0].url));
    assert.deepEqual(kube.log, []);

    const preview = await controller.previewStart(["image"]);
    assert.deepEqual(preview.stop, ["radiance"]);
    assert.deepEqual(preview.start, ["image"]);
    assert.equal(preview.startApproval, true);
    await controller.apply(preview.target, preview.signature, "account:admin");
    assert.deepEqual(kube.log, []);
  } finally {
    lease.release();
  }
  await controller.settled;
  assert.equal(
    (await controller.observe()).workloads.find(({ id }) => id === "image")?.phase,
    "running",
  );
  (await controller.acquire("image")).release();
});

test("an interrupted old automatic ComfyUI placement restores Radiance instead of starting ComfyUI", async () => {
  const store = sharedStore()();
  store.write({ desired: ["image"], home: ["radiance"], operations: [] });
  const { kube, controller } = fixture([], { withRadiance: true, store });
  await controller.reconcile();
  await controller.settled;
  assert.deepEqual(kube.log, ["scale radiance/radiance 1"]);
  assert.deepEqual((await controller.observe()).placement, ["radiance"]);
});

test("waiting on-demand work swaps Radiance out after its accepted work, and Radiance returns when idle", async () => {
  const { kube, controller, advance } = fixture(["radiance"], {
    withRadiance: true,
    onDemand: true,
  });
  await placeByHand(controller, ["radiance"]);
  assert.equal((await controller.observe()).swaps, "automatic");
  assert.equal(controller.keepsWaitingWork(radiance.url), false);
  const accepted = await controller.acquire("radiance");
  await assert.rejects(controller.acquire("image"), {
    status: 503,
    message: "Waiting for Image — Studio is switching the GPUs.",
  });
  await settle();
  // Nothing stops while Radiance's accepted work runs, and new Radiance work waits for the swap.
  assert.match((await controller.observe()).operation!.progress, /accepted operation on Radiance/);
  await assert.rejects(controller.acquire("radiance"), /Waiting for the runtime change to finish/);
  assert.deepEqual(kube.log, []);
  accepted.release();
  await controller.settled;
  assert.deepEqual(kube.log, [
    "scale radiance/radiance 0",
    "gone radiance/radiance",
    "scale comfyui/image 1",
  ]);
  assert.equal(
    (await controller.observe()).history[0].requestedBy,
    "automatic: switching to Image for waiting work",
  );
  const swapped = await controller.observe();
  assert.deepEqual(swapped.placement, ["radiance"]);
  assert.equal(controller.keepsWaitingWork(radiance.url + "/"), true);
  assert.equal(controller.keepsWaitingWork(workloads[0].url), true);
  assert.equal(swapped.workloads.find(({ id }) => id === "image")?.phase, "running");
  (await controller.acquire("image")).release();
  await assert.rejects(controller.acquire("radiance"), {
    message: "Waiting for Radiance — Studio switches the GPUs back once the other work finishes.",
  });
  // Not yet idle for two minutes: the swap stays.
  advance(60_000);
  await controller.swapOnDemand();
  assert.equal((await controller.observe()).operation, undefined);
  advance(60_000);
  await controller.swapOnDemand();
  await controller.settled;
  assert.deepEqual(kube.log.slice(3), [
    "scale comfyui/image 0",
    "gone comfyui/image",
    "scale radiance/radiance 1",
  ]);
  const status = await controller.observe();
  assert.match(status.history[0].requestedBy, /^automatic: back to Radiance after 2 minutes/);
  assert.equal(status.swaps, "automatic");
  assert.equal(controller.keepsWaitingWork(radiance.url), false);
  assert.equal(status.workloads.find(({ id }) => id === "image")?.phase, "parked");
  assert.equal(controller.keepsWaitingWork(workloads[0].url), true);
  (await controller.acquire("radiance")).release();
});

test("a manual Radiance return keeps Dream's waiting work while the worker starts", async () => {
  const store = sharedStore()();
  store.write({ desired: ["image"], home: ["radiance"], operations: [] });
  const { kube, controller } = fixture(["image"], { withRadiance: true, store });
  const lease = await controller.acquire("image");
  const plan = await controller.preview(["radiance"]);
  await controller.apply(plan.target, plan.signature, "account:admin");
  try {
    assert.equal(kube.log.length, 0);
    assert.equal(controller.keepsWaitingWork(radiance.url), true);
  } finally {
    lease.release();
    await controller.settled;
  }
  assert.equal(controller.keepsWaitingWork(radiance.url), false);
});

test("a placement by hand without Radiance pauses swaps until Radiance is placed again", async () => {
  // As the live record holds a conversion window: an apply of ComfyUI alone.
  const store = sharedStore()();
  store.write({ desired: ["image"], operations: [] });
  const { kube, controller } = fixture(["image"], { withRadiance: true, store });
  assert.equal((await controller.observe()).swaps, "paused");
  assert.equal(controller.keepsWaitingWork(radiance.url), false);
  assert.equal(controller.keepsWaitingWork(workloads[0].url), false);
  await assert.rejects(controller.acquire("video-tp2"), {
    message: "Waiting for Video-tp2 — approve its placement in Settings › Workers or MCP.",
  });
  await controller.swapOnDemand();
  await controller.reconcile();
  assert.deepEqual(kube.log, []);
  await placeByHand(controller, ["radiance"]);
  assert.equal((await controller.observe()).swaps, "automatic");
});

test("a Studio restart mid-swap keeps the swap, restores it and still returns to Radiance", async () => {
  const shared = sharedStore();
  let firstAlive = true;
  const first = fixture(["radiance"], {
    withRadiance: true,
    onDemand: true,
    store: shared(() => firstAlive),
  });
  await placeByHand(first.controller, ["radiance"]);
  await assert.rejects(first.controller.acquire("image"), /Studio is switching the GPUs/);
  while (!first.kube.log.includes("scale radiance/radiance 0")) await settle();
  firstAlive = false;
  // Studio restarts after stopping Radiance, before Image has started.
  const second = fixture([], { withRadiance: true, onDemand: true, store: shared() });
  const status = await second.controller.observe();
  assert.equal(status.history[0].status, "interrupted");
  assert.equal(status.swaps, "automatic");
  await second.controller.reconcile();
  await second.controller.settled;
  assert.deepEqual(second.kube.log, ["scale comfyui/image 1"]);
  (await second.controller.acquire("image")).release();
  second.advance(2 * 60_000);
  await second.controller.swapOnDemand();
  await second.controller.settled;
  assert.deepEqual(second.kube.log.slice(1), [
    "scale comfyui/image 0",
    "gone comfyui/image",
    "scale radiance/radiance 1",
  ]);
  await first.controller.settled;
});

/**
 * A queue whose Radiance work holds `leases` until it ends; `stale` ones go when released. `tiers`
 * holds the highest tier waiting on each workload, `foreground` that of its Studio and MCP work and
 * `since` when its oldest job of that tier was queued.
 */
function fakeQueue(stale: { release(): void }[] = []) {
  const leases: { release(): void }[] = [];
  const calls: string[] = [];
  const tiers = new Map<string, number>();
  const modelWait = new Set<string>();
  const foreground = new Map<string, number>();
  const since = new Map<string, number>();
  return {
    leases,
    calls,
    tiers,
    modelWait,
    foreground,
    since,
    queue: {
      waitingTier: (id: string, { includeModelWait = false, foregroundOnly = false } = {}) =>
        modelWait.has(id) && !includeModelWait
          ? Infinity
          : ((foregroundOnly ? foreground : tiers).get(id) ?? Infinity),
      waitingSince: (id: string, rank: number, { includeModelWait = false } = {}) =>
        (modelWait.has(id) && !includeModelWait) || tiers.get(id) !== rank
          ? Infinity
          : (since.get(id) ?? Infinity),
      load: () => ({
        radiance: {
          jobs: [
            {
              id: "job-1",
              title: "A lighthouse",
              status: "running" as const,
              since: "2026-10-27T00:00:00Z",
            },
          ],
          queued: 2,
        },
      }),
      cancel: async (id: string) => {
        calls.push(`cancel ${id}`);
        return { cancelled: 2, cancelling: 1 };
      },
      releaseStale: () => {
        for (const lease of stale.splice(0)) lease.release();
      },
      end: async (id: string) => {
        calls.push(`end ${id}`);
        for (const lease of leases.splice(0)) lease.release();
      },
    },
  };
}

test("waiting foreground work returns Radiance as soon as the upscale lease ends", async () => {
  const store = sharedStore()();
  store.write({ desired: ["image"], home: ["radiance"], operations: [] });
  const { kube, controller } = fixture(["image"], { withRadiance: true, onDemand: true, store });
  const { queue, tiers, foreground } = fakeQueue();
  controller.useQueue(queue);
  const accepted = await controller.acquire("image");

  try {
    tiers.set("radiance", 4);
    foreground.set("radiance", 4);
    await assert.rejects(controller.acquire("radiance", 4), /Waiting for Radiance/);
    await settle();
    assert.deepEqual(kube.log, []);
  } finally {
    accepted.release();
  }

  // A Dream image still has precedence over a Studio video.
  tiers.set("image", 3);
  await assert.rejects(controller.acquire("radiance", 4), /Waiting for Radiance/);
  await settle();
  assert.deepEqual(kube.log, []);

  tiers.delete("image");
  await assert.rejects(controller.acquire("radiance", 4), /Waiting for Radiance/);
  await settle();
  await controller.settled;
  assert.deepEqual(kube.log, [
    "scale comfyui/image 0",
    "gone comfyui/image",
    "scale radiance/radiance 1",
  ]);
  (await controller.acquire("radiance", 4)).release();
});

test("the oldest Dream job takes the GPUs in turn while Dream work keeps both workers busy", async () => {
  const store = sharedStore()();
  store.write({ desired: ["image"], home: ["radiance"], operations: [] });
  const { kube, controller, advance } = fixture(["image"], {
    withRadiance: true,
    onDemand: true,
    store,
  });
  const { queue, tiers, since } = fakeQueue();
  controller.useQueue(queue);
  // Image runs one Dream photo and has newer ones waiting; an older one waits for Radiance.
  tiers.set("image", 3).set("radiance", 3);
  since.set("radiance", 1).set("image", 2);
  const accepted = await controller.acquire("image", 3);
  advance(10 * 60_000);
  await assert.rejects(controller.acquire("radiance", 3), /Waiting for Radiance/);
  await settle();
  // Image's accepted work finishes first, and it takes no more.
  assert.deepEqual(kube.log, []);
  await assert.rejects(controller.acquire("image", 3), /Waiting for the runtime change/);
  accepted.release();
  await controller.settled;
  assert.deepEqual(kube.log, [
    "scale comfyui/image 0",
    "gone comfyui/image",
    "scale radiance/radiance 1",
  ]);
  assert.match(
    (await controller.observe()).history[0].requestedBy,
    /^automatic: back to Radiance for Dream work waiting its turn/,
  );

  // Image's newer work waits until Radiance has taken the job it returned for.
  advance(2 * 60_000);
  await assert.rejects(controller.acquire("image", 3), /Studio is switching the GPUs/);
  await settle();
  await controller.settled;
  assert.equal(kube.log.length, 3);
  const returnedFor = await controller.acquire("radiance", 3);
  // Radiance's next job came after the return began, so Image's older one has its turn.
  since.set("radiance", advance(0));
  await assert.rejects(controller.acquire("image", 3), /Studio is switching the GPUs/);
  await settle();
  returnedFor.release();
  await controller.settled;
  assert.deepEqual(kube.log.slice(3), [
    "scale radiance/radiance 0",
    "gone radiance/radiance",
    "scale comfyui/image 1",
  ]);
});

test("a Dream turn on the shared GPUs runs the batch that waited when it began", async () => {
  const store = sharedStore()();
  store.write({ desired: ["image"], home: ["radiance"], operations: [] });
  const { kube, controller, advance } = fixture(["image"], {
    withRadiance: true,
    onDemand: true,
    store,
  });
  const { queue, tiers, since } = fakeQueue();
  controller.useQueue(queue);
  // Interleaved streams of Dream photos for both sides, one job at a time on the placed one.
  const waiting: Record<string, number[]> = { radiance: [], image: [] };
  const sync = () => {
    for (const [side, jobs] of Object.entries(waiting)) {
      if (jobs.length) tiers.set(side, 3);
      else tiers.delete(side);
      since.set(side, Math.min(...jobs));
    }
  };
  const queueBoth = () => {
    waiting.radiance.push(advance(1000));
    waiting.image.push(advance(1000));
    sync();
  };
  for (let i = 0; i < 3; i++) queueBoth();
  const ran: string[] = [];
  for (let step = 0; step < 24; step++) {
    for (const side of ["radiance", "image"]) {
      const lease = await controller.acquire(side, 3).catch(() => undefined);
      if (!lease) continue;
      if (waiting[side].length) {
        waiting[side].shift();
        sync();
        ran.push(side);
      }
      lease.release();
    }
    if (step % 2) queueBoth();
    advance(60_000);
    await settle();
    await controller.settled;
  }
  // Each finished turn runs the whole batch that waited on its side when it began, not only the
  // job it switched for, and the GPUs switch once per turn.
  const turns = ran
    .join(" ")
    .match(/(\w+)( \1)*/g)!
    .map((turn) => turn.split(" ").length);
  assert.ok(turns.length >= 4, ran.join(" "));
  assert.ok(
    turns.slice(0, -1).every((jobs) => jobs >= 3),
    ran.join(" "),
  );
  assert.ok(kube.log.filter((line) => line.endsWith(" 1")).length <= turns.length + 1);
});

test("an upgrade cannot start parked Radiance over a temporary ComfyUI placement", async () => {
  const store = sharedStore()();
  store.write({ desired: ["image"], home: ["radiance"], operations: [] });
  const { kube, controller } = fixture(["image"], { withRadiance: true, store });
  const { queue, calls } = fakeQueue();
  controller.useQueue(queue);
  const lease = await controller.acquire("image");
  try {
    const parked = kube.deployments.get("radiance/radiance")!;
    parked.replicas = 1;
    parked.unschedulable = "cannot allocate all claims";
    kube.tick();

    await controller.reconcile();
    await controller.settled;
    assert.deepEqual(kube.log, ["scale radiance/radiance 0", "gone radiance/radiance"]);
    assert.deepEqual(calls, []);
    const status = await controller.observe();
    assert.deepEqual(status.placement, ["radiance"]);
    assert.equal(status.workloads.find(({ id }) => id === "image")?.phase, "running");
    assert.equal(status.workloads.find(({ id }) => id === "radiance")?.phase, "parked");
    assert.equal(status.history[0].status, "completed");
  } finally {
    lease.release();
  }
});

test("queued work keeps a starting ComfyUI deployment placed after Studio restarts", async () => {
  const store = sharedStore()();
  store.write({ desired: ["image"], home: ["radiance"], operations: [] });
  const { kube, controller, advance } = fixture(["image"], { withRadiance: true, store });
  const { queue, tiers, modelWait } = fakeQueue();
  controller.useQueue(queue);
  tiers.set("image", 3);
  modelWait.add("image");
  kube.deployments.get("comfyui/image")!.pods[0].ready = false;
  await assert.rejects(controller.acquire("image"), /Waiting for Image to start/);

  advance(2 * 60_000);
  await controller.swapOnDemand();
  assert.equal((await controller.observe()).operation, undefined);
  assert.deepEqual(kube.log, []);

  tiers.set("radiance", 0);
  advance(2 * 60_000);
  await controller.swapOnDemand();
  await controller.settled;
  assert.deepEqual(kube.log, [
    "scale comfyui/image 0",
    "gone comfyui/image",
    "scale radiance/radiance 1",
  ]);
});

test("Radiance restarts without waiting for its work, which ends, and Cancel Queue reaches the queue", async () => {
  const { kube, controller } = fixture(["radiance"], { withRadiance: true });
  assert.throws(() => controller.cancelQueue("radiance"), { status: 503 });
  const { leases, calls, queue } = fakeQueue();
  controller.useQueue(queue);
  leases.push(await controller.acquire("radiance"));
  const status = (await controller.observe()).workloads.find((item) => item.id === "radiance")!;
  assert.deepEqual(
    [status.radiance, status.jobs?.[0].title, status.queued],
    [true, "A lighthouse", 2],
  );
  assert.deepEqual(await controller.cancelQueue("radiance"), { cancelled: 2, cancelling: 1 });
  assert.throws(() => controller.cancelQueue("missing"), { status: 400 });
  await assert.rejects(controller.restart("image", "local", true), {
    status: 400,
    message: "Only Radiance restarts without waiting for its work.",
  });
  const operation = await controller.restart("radiance", "account:admin", true);
  await controller.settled;
  assert.deepEqual(kube.log, [
    "scale radiance/radiance 0",
    "gone radiance/radiance",
    "scale radiance/radiance 1",
  ]);
  assert.deepEqual(calls, ["cancel radiance", "end radiance"]);
  assert.equal(controller.operation(operation.id).status, "completed");
  assert.equal(controller.status().find((item) => item.id === "radiance")!.acceptedOperations, 0);
});

test("a switch waiting on Radiance's work drops stale leases and stops waiting once Radiance is forced", async () => {
  const { kube, controller } = fixture(["radiance"], { withRadiance: true, onDemand: true });
  await placeByHand(controller, ["radiance"]);
  const stale = await controller.acquire("radiance");
  const { leases, queue, tiers } = fakeQueue([stale]);
  tiers.set("image", 0);
  controller.useQueue(queue);
  leases.push(await controller.acquire("radiance"));
  await assert.rejects(controller.acquire("image"), /Studio is switching the GPUs/);
  await settle();
  // The stale lease is gone; the job still running holds the switch.
  const running = (await controller.observe()).operation!;
  assert.match(running.progress, /^Waiting for 1 accepted operation on Radiance/);
  assert.deepEqual(kube.log, []);
  // Forcing joins the running switch rather than starting another change.
  assert.equal((await controller.restart("radiance", "account:admin", true)).id, running.id);
  await controller.settled;
  assert.deepEqual(kube.log, [
    "scale radiance/radiance 0",
    "gone radiance/radiance",
    "scale comfyui/image 1",
  ]);
  assert.equal(controller.operation(running.id).status, "completed");
});

test("a swap whose on-demand work went away leaves Radiance running", async () => {
  const { kube, controller } = fixture(["radiance"], { withRadiance: true, onDemand: true });
  await placeByHand(controller, ["radiance"]);
  const { tiers, queue } = fakeQueue();
  tiers.set("image", 0);
  controller.useQueue(queue);
  const accepted = await controller.acquire("radiance");
  await assert.rejects(controller.acquire("image"), /Studio is switching the GPUs/);
  await settle();
  tiers.delete("image");
  accepted.release();
  await controller.settled;
  assert.deepEqual(kube.log, []);
  assert.equal((await controller.observe()).operation, undefined);
  // That isn't a failed swap: new ComfyUI work swaps at once.
  await assert.rejects(controller.acquire("image"), /Studio is switching the GPUs/);
  await controller.settled;
});

test("a cold swap returns as soon as its last waiting job goes away", async () => {
  const { kube, controller } = fixture(["radiance"], { withRadiance: true, onDemand: true });
  await placeByHand(controller, ["radiance"]);
  const { tiers, queue, modelWait } = fakeQueue();
  controller.useQueue(queue);
  kube.deployments.get("comfyui/image")!.unschedulable = "The worker image is still starting.";
  tiers.set("image", 3);
  await assert.rejects(controller.acquire("image"), /Studio is switching the GPUs/);
  await settle();
  await settle();
  assert.equal(kube.deployments.get("comfyui/image")!.replicas, 1);
  const swap = (await controller.observe()).operation!;
  modelWait.add("image");
  await settle();
  assert.equal(controller.operation(swap.id).status, "running");

  tiers.delete("image");
  await controller.settled;
  await settle();
  await controller.settled;
  assert.equal(controller.operation(swap.id).error, "No work is waiting for the GPU switch.");
  assert.deepEqual(kube.log, [
    "scale radiance/radiance 0",
    "gone radiance/radiance",
    "scale comfyui/image 1",
    "scale comfyui/image 0",
    "gone comfyui/image",
    "scale radiance/radiance 1",
  ]);
  const status = await controller.observe();
  assert.deepEqual(status.placement, ["radiance"]);
  assert.match(status.history[0].requestedBy, /after the waiting work went away/);
});

test("a swap for on-demand work holds while Radiance has work of a higher tier waiting", async () => {
  const { kube, controller } = fixture(["radiance"], { withRadiance: true, onDemand: true });
  await placeByHand(controller, ["radiance"]);
  const { tiers, foreground, queue } = fakeQueue();
  controller.useQueue(queue);
  const accepted = await controller.acquire("radiance");
  // MCP work waits for Image while manual work waits for Radiance.
  tiers.set("image", 1).set("radiance", 0);
  foreground.set("image", 1).set("radiance", 0);
  await assert.rejects(controller.acquire("image"), /Studio is switching the GPUs/);
  accepted.release();
  await settle();
  assert.equal(
    (await controller.observe()).operation!.progress,
    "Waiting for higher-priority work on Radiance first.",
  );
  await assert.rejects(
    controller.acquire("radiance", 1),
    /Waiting for the runtime change to finish/,
  );
  await assert.rejects(
    controller.acquire("radiance", 3),
    /Waiting for the runtime change to finish/,
  );
  const manual = await controller.acquire("radiance", 0);
  tiers.set("radiance", 1);
  foreground.set("radiance", 1);
  await settle();
  assert.match((await controller.observe()).operation!.progress, /accepted operation on Radiance/);
  // Work of the swap's own tier waits for it.
  await assert.rejects(
    controller.acquire("radiance", 1),
    /Waiting for the runtime change to finish/,
  );
  assert.deepEqual(kube.log, []);
  manual.release();
  await controller.settled;
  assert.deepEqual(kube.log, [
    "scale radiance/radiance 0",
    "gone radiance/radiance",
    "scale comfyui/image 1",
  ]);
});

test("Radiance short of host memory restarts once idle and quiet, then queues the failed work again", async () => {
  const { kube, controller, advance, radianceBusy } = fixture(["radiance"], {
    withRadiance: true,
  });
  let reason: string | undefined;
  const retried: string[] = [];
  controller.useQueue({
    waitingTier: () => Infinity,
    waitingSince: () => Infinity,
    load: () => ({ radiance: { jobs: [], queued: 1 } }),
    memoryFailure: () => reason,
    retryMemoryFailures: () => {
      assert.deepEqual(kube.log, ["scale radiance/radiance 0", "gone radiance/radiance"]);
      retried.push("job-1");
      reason = undefined;
    },
    cancel: async () => ({ cancelled: 0, cancelling: 0 }),
    releaseStale: () => {},
    end: async () => {},
  });
  const failed = await controller.acquire("radiance");
  reason =
    "Radiance: tables placed in host memory cannot be pinned: 39.20 GiB available, the fleet keeps 8.00 GiB free";
  await assert.rejects(controller.acquire("radiance"), /waiting for Radiance to free host memory/i);
  assert.match(
    (await controller.observe()).workloads.find((item) => item.id === "radiance")!.reason!,
    /^Restarts once idle to free host memory/,
  );
  await controller.restartWhenIdle();
  assert.deepEqual([kube.log, retried], [[], []]);
  failed.release();
  // Accepted work only just finished. Queued work waits behind the recovery.
  await controller.restartWhenIdle();
  assert.deepEqual([kube.log, retried], [[], []]);
  advance(60_000);
  // Radiance still answers text outside Studio's queue.
  radianceBusy.value = true;
  await controller.restartWhenIdle();
  assert.deepEqual(kube.log, []);
  radianceBusy.value = false;
  const shutdown = new AbortController();
  const checking = controller.restartWhenIdle(shutdown.signal);
  shutdown.abort();
  await checking;
  assert.deepEqual([kube.log, retried], [[], []]);
  await controller.restartWhenIdle();
  await controller.settled;
  assert.deepEqual(kube.log, [
    "scale radiance/radiance 0",
    "gone radiance/radiance",
    "scale radiance/radiance 1",
  ]);
  const [restart] = (await controller.observe()).history;
  assert.deepEqual(
    [restart.type, restart.status, restart.requestedBy],
    [
      "restart",
      "completed",
      "automatic: freeing host memory after tables placed in host memory cannot be pinned: 39.20 GiB available, the fleet keeps 8.00 GiB free",
    ],
  );
  assert.deepEqual(retried, ["job-1"]);
  // Done once: a later pass restarts nothing.
  advance(120_000);
  await controller.restartWhenIdle();
  assert.equal(kube.log.length, 3);
});
