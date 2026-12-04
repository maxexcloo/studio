import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { ComposerInput } from "../../shared/generation-input.ts";
import { runBackend } from "../../shared/profiles.ts";
import type { Graph } from "../domain/workflow-modes.ts";
import { startFakeComfy } from "../fixtures/fake-comfy.ts";
import type { StudioDocument } from "../generation/custom-workflows.ts";
import { radianceInfo } from "../providers/radiance.ts";
import { listWorkers, reloadWorkers, workerById } from "../runtime/workers.ts";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-profile-backends-"));
process.env.STUDIO_DATA_DIR = temporary;
process.env.STUDIO_WORKERS = JSON.stringify([
  { id: "primary", url: "http://127.0.0.1:9", capabilities: ["image", "video", "models"] },
  { id: "second", url: "http://127.0.0.1:10", capabilities: ["image"] },
]);
const { backendCandidates, combineBackends } = await import("./backends.ts");
const { guideStore, profileStore } = await import("./store.ts");
const { getCustomWorkflow, metadataFromJson, userWorkflowsDir } =
  await import("../generation/custom-workflows.ts");
const { Store } = await import("../domain/store.ts");
const { runtimeDatabase } = await import("../persistence/runtime.ts");
const { inferModels } = await import("../model/models.ts");
const { createModelCatalogue } = await import("../model/catalogue.ts");
const { createGenerationSubmission } = await import("../generation/generation-routes.ts");
const { putGalleryItems } = await import("../gallery/store.ts");
const { mergeWorkerModels, moveTargets, noteWorkerProfiles, noteWorkerReachable, routeJob } =
  await import("../comfy/backends.ts");
const { readEditableProfile, saveEditableProfile, validateProfileText } =
  await import("./editor.ts");
const { generationSettings } = await import("../gallery/records.ts");
const { timingKey } = await import("../domain/generation-timing.ts");
const { generationEstimate, recordGeneration } = await import("../domain/timings.ts");
const { loadWorkflowPreferences, saveWorkflowPreferences } =
  await import("./workflow-catalogue.ts");
const { McpMedia } = await import("../mcp/media.ts");
test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));

const radianceBlock = {
  controls: { prompt: { node: "1", input: "prompt" }, steps: { node: "1", input: "steps" } },
  defaults: { steps: 8, width: 1536, height: 1536 },
  mediaInputs: [],
  description: "Radiance runtime.",
};
const radianceGraph: Graph = {
  1: { class_type: "RadianceImageGenerate", inputs: { prompt: "", steps: 8 } },
  2: { class_type: "SaveImage", inputs: { images: ["1", 0] } },
};
const comfyBlock = {
  controls: {
    prompt: { node: "2", input: "text" },
    startImage: { node: "3", input: "image" },
  },
  defaults: { steps: 8, width: 2048, height: 2048 },
  description: "ComfyUI graph.",
};
const comfyGraph: Graph = {
  1: { class_type: "UNETLoader", inputs: { unet_name: "krea2.safetensors" } },
  2: { class_type: "CLIPTextEncode", inputs: { text: "" } },
  3: { class_type: "LoadImage", inputs: { image: "" } },
  4: { class_type: "SaveImage", inputs: { images: ["2", 0] } },
};
const single = (id: string, name: string, block: object, graph: Graph) =>
  `${JSON.stringify({ studio: { id, name, kind: "image", family: "krea2", ...block }, graph }, null, 2)}\n`;
const write = (id: string, text: string) =>
  fs.writeFileSync(path.join(userWorkflowsDir, `${id}.json`), text);
const radianceId = "image-krea2-turbo-radiance";
const comfyId = "image-krea2-turbo-comfyui";
const combinedId = "image-krea2-turbo";
const comfyNodes: Record<string, unknown> = {
  ...Object.fromEntries(
    ["KSampler", "CLIPTextEncode", "VAEDecode", "LoadImage", "SaveImage"].map((name) => [
      name,
      { input: { required: {} } },
    ]),
  ),
  UNETLoader: { input: { required: { unet_name: [["krea2.safetensors"]] } } },
};
const allNodes = { ...comfyNodes, RadianceImageGenerate: { input: { required: {} } } };

fs.mkdirSync(userWorkflowsDir, { recursive: true });
write(
  radianceId,
  single(radianceId, "Krea 2 Turbo · Radiance · Fast · 8 Steps", radianceBlock, radianceGraph),
);
write(
  comfyId,
  single(comfyId, "Krea 2 Turbo · ComfyUI · Fast · 8 Steps · 1 Reference", comfyBlock, comfyGraph),
);
// A Radiance-only model: no pair.
write(
  "image-vesperq-v4-radiance",
  single("image-vesperq-v4-radiance", "Vesper Q V4 · Radiance", radianceBlock, radianceGraph),
);
fs.mkdirSync(path.join(temporary, "guides"), { recursive: true });
fs.writeFileSync(
  path.join(temporary, "guides", "prompting.json"),
  JSON.stringify({
    packs: { krea2: { summary: "Krea." } },
    meta: {},
    families: {},
    profiles: { [`custom:${comfyId}`]: { pack: "krea2" } },
    negatives: { [`custom:${comfyId}`]: { effect: "none" } },
    variants: {},
  }),
);
saveWorkflowPreferences(
  {
    lastUsed: { [`custom:${comfyId}`]: "2026-10-20T00:00:00.000Z" },
  },
  { immediate: true },
);
for (const backend of ["radiance", "comfyui"])
  for (let run = 0; run < 3; run++)
    recordGeneration({
      body: {
        kind: "image",
        model: `custom:image-krea2-turbo-${backend}`,
        width: 1024,
        height: 1024,
        steps: 8,
      },
      result: { runMs: backend === "radiance" ? 2000 : 6000 },
    });

type Backend = NonNullable<NonNullable<StudioDocument["studio"]>["backends"]>[string] & {
  graph: Graph;
};
const combinedRaw = (backend = "radiance") => {
  const backends: Record<string, Backend> = {
    comfyui: { ...comfyBlock, graph: comfyGraph },
    radiance: { ...radianceBlock, graph: radianceGraph },
  };
  return {
    studio: {
      id: "combined",
      name: "Krea 2 Turbo · Fast",
      kind: "image",
      family: "krea2",
      prompting: { name: "Krea 2" },
      backend,
      backends,
    },
  };
};

test("a combined profile loads as its shared fields with the selected backend's block over them", () => {
  const radiance = metadataFromJson(combinedRaw());
  assert.equal(radiance.backend, "radiance");
  assert.deepEqual(radiance.backendIds, ["comfyui", "radiance"]);
  assert.equal(radiance.name, "Krea 2 Turbo · Fast");
  assert.equal(radiance.prompting!.name, "Krea 2");
  assert.equal(radiance.description, "Radiance runtime.");
  assert.equal(radiance.defaults.width, 1536);
  assert.equal(radiance.capabilities.startImage, false);
  assert.deepEqual(radiance.requiredNodes, ["RadianceImageGenerate", "SaveImage"]);

  const comfy = metadataFromJson(combinedRaw(), "", { backend: "comfyui" });
  assert.equal(comfy.backend, "comfyui");
  assert.equal(comfy.defaults.width, 2048);
  assert.equal(comfy.capabilities.startImage, true);
  assert.equal(comfy.graph[1].class_type, "UNETLoader");
  // A backend the profile doesn't define runs the selected one; there is no silent other choice.
  assert.equal(metadataFromJson(combinedRaw(), "", { backend: "cloud" }).backend, "radiance");
  // A profile with one graph is unchanged.
  assert.equal(metadataFromJson(JSON.parse(readEditableProfile(comfyId).text)).backend, undefined);
});

test("a combined profile is checked on every backend, and must name backends Studio runs", () => {
  const text = (raw: object) => JSON.stringify(raw);
  assert.ok(validateProfileText("combined", text(combinedRaw())).ok);
  const broken = combinedRaw();
  broken.studio.backends.comfyui.controls!.prompt = { node: "9", input: "text" };
  const checked = validateProfileText("combined", text(broken));
  assert.equal(checked.ok, false);
  assert.match(checked.errors[0], /^studio\.backends\.comfyui: controls\.prompt points at node 9/);
  const unknown = combinedRaw("cloud");
  assert.match(
    validateProfileText("combined", text(unknown)).errors.join(" "),
    /studio\.backend must name one of studio\.backends/,
  );
  const extra = combinedRaw();
  extra.studio.backends.vllm = { ...radianceBlock, graph: radianceGraph };
  assert.match(
    validateProfileText("combined", text(extra)).errors.join(" "),
    /studio\.backends\.vllm isn't a backend Studio runs/,
  );
});

test("readiness follows the selected backend, with the reason, and never falls back", () => {
  write("combined", `${JSON.stringify(combinedRaw(), null, 2)}\n`);
  try {
    // Only ComfyUI's nodes: the Radiance-selected profile shows as not ready, with why.
    const comfyOnly = inferModels(comfyNodes).profiles.find(
      (profile) => profile.id === "custom:combined",
    );
    assert.ok(comfyOnly);
    assert.equal(comfyOnly.ready, false);
    assert.equal(comfyOnly.backend, "radiance");
    assert.match(comfyOnly.readyReason!, /^Radiance isn't ready: .*RadianceImageGenerate/);
    assert.deepEqual(
      comfyOnly.backendOptions!.map(({ id, ready }) => [id, ready]),
      [
        ["comfyui", true],
        ["radiance", false],
      ],
    );
    assert.equal(comfyOnly.label, "Krea 2 Turbo · Fast");
    // Everything there: ready on its backend.
    const everything = inferModels(allNodes).profiles.find(
      (profile) => profile.id === "custom:combined",
    );
    assert.ok(everything);
    assert.equal(everything.ready, undefined);
    assert.equal(everything.defaults.width, 1536);
    // A run that asks for ComfyUI validates against ComfyUI's profile.
    const asked = inferModels(
      comfyNodes,
      {},
      {
        profileBackends: { "custom:combined": "comfyui" },
      },
    ).profiles.find((profile) => profile.id === "custom:combined");
    assert.ok(asked);
    assert.equal(asked.backend, "comfyui");
    assert.equal(asked.ready, undefined);
    assert.equal(asked.defaults.width, 2048);
    // No backend can run here: not listed, as any other profile whose nodes are missing.
    const { LoadImage: _loadImage, ...neither } = comfyNodes;
    const listed = inferModels(neither).profiles;
    assert.ok(listed);
    assert.ok(!listed.some((profile) => profile.id === "custom:combined"));
    // The worker's inventory names each backend it can run, so routing follows the run's backend.
    noteWorkerProfiles("second", [comfyOnly]);
    noteWorkerProfiles("primary", [comfyOnly]);
    assert.equal(
      routeJob("image", { profileId: "custom:combined", backend: "comfyui" })?.id,
      "primary",
      "both workers can run ComfyUI; the first wins",
    );
    // A worker that just failed to answer is passed over, and tried again a minute later.
    noteWorkerReachable("primary", false);
    assert.equal(
      routeJob("image", { profileId: "custom:combined", backend: "comfyui" })?.id,
      "second",
    );
    noteWorkerReachable("primary", false, undefined, Date.now() - 61_000);
    assert.equal(
      routeJob("image", { profileId: "custom:combined", backend: "comfyui" })?.id,
      "primary",
    );
    noteWorkerProfiles("primary", []);
    assert.equal(
      routeJob("image", { profileId: "custom:combined", backend: "comfyui" })?.id,
      "second",
    );
    // Queued work never moves to a worker Studio scales until it answers, so it can't bounce
    // between a busy worker and a stopped one due a retry; one Studio doesn't scale stays a choice.
    const targets = (scaled: boolean) =>
      moveTargets("image", "", "", () => scaled).map((worker) => worker.id);
    assert.deepEqual(targets(true), []);
    assert.deepEqual(targets(false), ["primary", "second"]);
    noteWorkerReachable("primary", true);
    assert.deepEqual(targets(true), ["primary"]);
    // Each backend takes its own worker's catalogue.
    const radianceNodes = radianceInfo([]);
    const { RadianceImageGenerate: _imageNode, ...missingImage } = radianceNodes;
    const radiance = inferModels(radianceNodes).profiles.find(({ id }) => id === "custom:combined");
    const unreadyRadiance = inferModels(
      missingImage,
      {},
      { includeUnavailableBackends: true },
    ).profiles.find(({ id }) => id === "custom:combined");
    const radianceWorker: ReturnType<typeof listWorkers>[number] = {
      id: "radiance",
      name: "Radiance",
      url: "",
      slots: 1,
      backend: "radiance",
      capabilities: ["image"],
    };
    const merged = mergeWorkerModels([
      { worker: workerById("second")!, models: { profiles: [comfyOnly] } },
      {
        worker: radianceWorker,
        models: { profiles: [unreadyRadiance!] },
      },
      {
        worker: { ...radianceWorker, id: "spare" },
        models: { profiles: [radiance!] },
      },
    ]).profiles.find((profile) => profile.id === "custom:combined");
    assert.ok(merged);
    assert.equal(merged.ready, undefined);
    assert.ok(merged.backendOptions!.every((option) => option.ready));
  } finally {
    fs.rmSync(path.join(userWorkflowsDir, "combined.json"));
  }
});

test("combined admission queues parked variants and keeps worker, reference and permission checks", async (t) => {
  const info = { ...comfyNodes };
  const comfy = await startFakeComfy({ objectInfo: info });
  t.after(() => comfy.close());
  let radianceReads = 0;
  const coldCatalogue = Promise.withResolvers<void>();
  t.after(() => coldCatalogue.resolve());
  const radiance = http.createServer(async (_request, response) => {
    radianceReads++;
    await coldCatalogue.promise;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: [] }));
  });
  await new Promise<void>((resolve) => radiance.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    radiance.closeAllConnections();
    radiance.close();
  });

  const workers = [
    { id: "comfy", url: comfy.url, capabilities: ["image", "video"] },
    {
      id: "radiance",
      url: `http://127.0.0.1:${(radiance.address() as AddressInfo).port}`,
      backend: "radiance",
      capabilities: ["image"],
    },
    {
      id: "spare",
      url: "http://127.0.0.1:11",
      backend: "radiance",
      capabilities: ["image"],
    },
  ];
  const previousWorkers = process.env.STUDIO_WORKERS;
  const previousDefault = process.env.STUDIO_DEFAULT_IMAGE_PROFILE;
  process.env.STUDIO_DEFAULT_IMAGE_PROFILE = "custom:combined";
  const configure = (entries: typeof workers) => {
    process.env.STUDIO_WORKERS = JSON.stringify(entries);
    reloadWorkers();
  };
  t.after(() => {
    configure(JSON.parse(previousWorkers!));
    if (previousDefault === undefined) delete process.env.STUDIO_DEFAULT_IMAGE_PROFILE;
    else process.env.STUDIO_DEFAULT_IMAGE_PROFILE = previousDefault;
    fs.rmSync(path.join(userWorkflowsDir, "combined.json"));
  });

  const raw = structuredClone(combinedRaw());
  raw.studio.backends.radiance.graph[3] = { class_type: "MissingRadianceNode", inputs: {} };
  raw.studio.backends.comfyui.mediaInputs = [
    {
      id: "comfy-reference",
      kind: "image",
      label: "Comfy Reference",
      control: { node: "3", input: "image" },
      required: true,
    },
  ];
  write("combined", JSON.stringify(raw));
  const owned = {
    id: "owned",
    ownerId: "artist",
    type: "image",
    status: "done",
    url: "/fixture.png",
    createdAt: "2026-11-19T00:00:00Z",
  };
  putGalleryItems([owned]);
  const artist = {
    authenticated: true,
    userId: "artist",
    role: "user",
    generationProfiles: ["custom:combined"],
    features: { loras: false },
  };
  const request = (input = {}) => ({
    kind: "image",
    profileId: "custom:combined",
    prompt: "A lighthouse",
    ...input,
  });
  let parked = new Set(["radiance", "spare"]);
  const store = new Store(runtimeDatabase(temporary));
  const runtime = {
    controller: { workloads: workers, parked: async () => parked },
  } as unknown as NonNullable<Parameters<typeof createModelCatalogue>[0]["runtime"]>;
  const catalogue = createModelCatalogue({
    store: { workerModels: () => undefined, saveWorkerModels: () => {}, profileOutcomes: () => [] },
    runtime,
  });
  const routes = createGenerationSubmission({
    ...catalogue,
    store,
    loadComfyContext: async () => ({ info }),
    prompting: () => null,
  });
  configure(workers.slice(0, 2));
  const waiting = (backend: string) => ({
    status: 200,
    payload: { ok: true, backend, waiting: true },
  });
  const { models } = await catalogue.mediaModels();
  const profile = models.profiles.find(({ id }) => id === "custom:combined");
  assert.ok(profile);
  assert.equal(models.defaults.imageModel, profile.id);
  assert.equal(profile.availability, "parked");
  assert.equal(profile.ready, undefined);
  assert.equal(profile.readyReason, undefined);
  assert.equal(profile.defaults.width, 1536);
  assert.equal(profile.backendOptions!.find(({ id }) => id === "radiance")!.ready, undefined);
  assert.deepEqual(await routes.validateInput(request(), artist), waiting("radiance"));
  assert.equal(radianceReads, 0);
  assert.equal(
    (await routes.validateInput(request(), { ...artist, generationProfiles: [] })).status,
    403,
  );
  assert.match(
    (await routes.validateInput(request({ loras: [{ name: "style.safetensors" }] }), artist))
      .payload.error as string,
    /LoRAs are off/,
  );

  parked = new Set(["spare"]);
  try {
    const ready = await routes.validateInput(
      request({
        profileBackend: "comfyui",
        workflow: profile.workflow,
        model: profile.model,
        referenceAssets: [{ slot: "comfy-reference", assetId: "owned" }],
      }),
      artist,
    );
    assert.deepEqual(ready, { status: 200, payload: { ok: true, backend: "comfy" } });
  } finally {
    coldCatalogue.resolve();
  }
  const missing = await routes.validateInput(request(), artist);
  assert.equal(missing.status, 409);
  assert.match(missing.payload.error as string, /missing MissingRadianceNode/);
  assert.notEqual((await catalogue.mediaModels()).models.defaults.imageModel, profile.id);
  assert.ok(radianceReads > 0);

  configure(workers);
  assert.deepEqual(await routes.validateInput(request(), artist), waiting("spare"));
  assert.equal(routeJob("image", { profileId: profile.id, backend: profile.backend })?.id, "spare");

  configure(workers.slice(0, 1));
  const noWorker = await routes.validateInput(request(), artist);
  assert.equal(noWorker.status, 503);
  assert.equal(noWorker.payload.reason, "no-worker");
  assert.notEqual((await catalogue.mediaModels()).models.defaults.imageModel, profile.id);

  configure(workers.slice(0, 2));
  parked = new Set(["comfy"]);
  const alternate = (referenceAssets: ComposerInput["referenceAssets"]) =>
    request({ profileBackend: "comfyui", referenceAssets });
  assert.deepEqual(
    await routes.validateInput(alternate([{ slot: "comfy-reference", assetId: "owned" }]), artist),
    waiting("comfy"),
  );
  assert.match(
    (await routes.validateInput(alternate([]), artist)).payload.error as string,
    /is required/,
  );
  const unowned = await routes.validateInput(
    alternate([{ slot: "comfy-reference", assetId: "owned" }]),
    { ...artist, userId: "other" },
  );
  assert.equal(unowned.status, 400);
  assert.match(unowned.payload.error as string, /belonging to this account/);
  assert.ok(comfy.requests.every(({ method }) => method === "GET"));
});

test("backend choices include their own reference slots, controls and defaults", () => {
  const raw = combinedRaw();
  for (const [backend, count] of [
    ["comfyui", 10],
    ["radiance", 4],
  ] as const) {
    const own = raw.studio.backends[backend];
    own.graph[3] = { class_type: "LoadImage", inputs: { image: "" } };
    own.mediaInputs = Array.from({ length: count }, (_, index) => ({
      id: index ? `reference-${index + 1}` : "reference",
      kind: "image",
      control: { node: "3", input: "image" },
    }));
  }
  raw.studio.backends.radiance.graph[1].inputs.model = "krea-2-turbo-bf16";
  raw.studio.backends.radiance.loraStack = { adapter: "radiance-tags-v1", node: "1", max: 4 };
  write("combined", JSON.stringify(raw));
  try {
    const selected = inferModels(allNodes).profiles.find(
      (profile) => profile.id === "custom:combined",
    );
    assert.ok(selected);
    const backend = Object.fromEntries(
      selected.backendOptions!.map((option) => [option.id, option.profile]),
    );
    assert.equal(backend.radiance!.mediaInputs!.length, 4);
    assert.equal(backend.comfyui!.mediaInputs!.length, 10);
    assert.equal(backend.radiance!.defaults.width, 1536);
    assert.equal(backend.comfyui!.defaults.width, 2048);
    assert.equal(backend.radiance!.maxLoras, 4);
    assert.equal(backend.comfyui!.maxLoras, undefined);
    assert.equal(backend.radiance!.backendOptions!.length, 0);
  } finally {
    fs.rmSync(path.join(userWorkflowsDir, "combined.json"));
  }
});

test("a combined profile lists the LoRAs of the backend its LoRA runs move to", () => {
  const raw = combinedRaw();
  raw.studio.backends.radiance.graph[1].inputs.model = "krea-2-turbo-iq8r";
  raw.studio.backends.radiance.capabilities = { lora: true };
  raw.studio.backends.radiance.loraStack = { adapter: "radiance-tags-v1", node: "1", max: 4 };
  const comfy = raw.studio.backends.comfyui;
  comfy.graph[5] = { class_type: "Power Lora Loader (rgthree)", inputs: {} };
  comfy.capabilities = { lora: true };
  comfy.loraStack = { adapter: "rgthree-power-v1", node: "5" };
  write("combined", JSON.stringify(raw));
  try {
    const nodes = {
      ...allNodes,
      "Power Lora Loader (rgthree)": { input: { required: {} } },
      LoraLoader: { input: { required: { lora_name: [["style.safetensors"]] } } },
    };
    const listed = inferModels(nodes).profiles.find((profile) => profile.id === "custom:combined");
    assert.ok(listed);
    const radiance = listed.backendOptions!.find((option) => option.id === "radiance")!.profile!;
    assert.equal(radiance.capabilities.lora, false);
    assert.equal(listed.capabilities.lora, true);
    assert.equal(listed.loraAdapter, "rgthree-power-v1");
    assert.deepEqual(listed.options.loras, ["style.safetensors"]);
    // A bf16 Radiance model takes the LoRAs itself.
    raw.studio.backends.radiance.graph[1].inputs.model = "moss-image-base-bf16dit";
    write("combined", JSON.stringify(raw));
    const bf16 = inferModels(nodes).profiles.find((profile) => profile.id === "custom:combined");
    assert.ok(bf16);
    assert.equal(bf16.backendOptions!.find((option) => option.id === "radiance")!.loras, true);
    assert.equal(bf16.loraAdapter, "radiance-tags-v1");
    assert.equal(bf16.maxLoras, 4);
  } finally {
    fs.rmSync(path.join(userWorkflowsDir, "combined.json"));
  }
});

test("the preview pairs one model's Radiance and ComfyUI profiles and says what differs", () => {
  const preview = backendCandidates();
  assert.equal(preview.pairs.length, 1);
  const [pair] = preview.pairs;
  assert.equal(pair.id, combinedId);
  assert.equal(pair.name, "Krea 2 Turbo · Fast · 8 Steps");
  assert.equal(pair.radiance.id, radianceId);
  assert.equal(pair.comfyui.id, comfyId);
  assert.deepEqual(
    pair.differences.map(({ label }) => label),
    ["Size", "References", "Guide", "Negative Prompt"],
  );
  assert.deepEqual(pair.differences[0], {
    label: "Size",
    radiance: "1536×1536",
    comfyui: "2048×2048",
  });
});

test("combining needs the preview's hash, backs up and is safe to repeat", () => {
  const preview = backendCandidates();
  const selections = [
    { radiance: radianceId, comfyui: comfyId, name: "Krea 2 Turbo · Fast", backend: "radiance" },
  ];
  assert.throws(() => combineBackends({ hash: "stale", selections }), { status: 409 });
  assert.throws(
    () =>
      combineBackends({ hash: preview.hash, selections: [{ radiance: radianceId, comfyui: "x" }] }),
    { status: 400 },
  );
  assert.ok(fs.existsSync(path.join(userWorkflowsDir, `${radianceId}.json`)));

  const result = combineBackends({ hash: preview.hash, selections, by: "admin-1" });
  assert.deepEqual(result.combined, [
    {
      id: combinedId,
      name: "Krea 2 Turbo · Fast",
      backend: "radiance",
      from: [radianceId, comfyId],
    },
  ]);
  for (const id of [radianceId, comfyId]) {
    assert.ok(!fs.existsSync(path.join(userWorkflowsDir, `${id}.json`)));
    assert.ok(profileStore().versions(id).length >= 1);
  }

  const raw = JSON.parse(readEditableProfile(combinedId).text);
  assert.equal(raw.studio.backend, "radiance");
  assert.deepEqual(Object.keys(raw.studio.backends), ["comfyui", "radiance"]);
  assert.equal(raw.studio.backends.comfyui.graph[1].class_type, "UNETLoader");
  assert.equal(raw.studio.backends.radiance.description, "Radiance runtime.");
  assert.equal(profileStore().meta(combinedId).version, 1);
  // The guide binding and negatives of the default backend go to the combined id... here Radiance
  // has none; the old ids' entries go.
  const { bindings } = guideStore().bindings();
  for (const section of Object.values(bindings))
    assert.deepEqual(
      Object.keys(section).filter((key) => key.startsWith("custom:")),
      [],
    );
  assert.deepEqual(Object.keys(loadWorkflowPreferences().lastUsed), [`custom:${combinedId}`]);
  // Earlier timings now speak for the combined profile on each backend.
  const sized = { kind: "image", width: 1024, height: 1024, steps: 8 };
  assert.equal(
    generationEstimate({ ...sized, model: `custom:${combinedId}`, profileBackend: "radiance" })
      ?.totalMs,
    2000,
  );
  assert.equal(
    generationEstimate({ ...sized, model: `custom:${combinedId}`, profileBackend: "comfyui" })
      ?.totalMs,
    6000,
  );

  assert.deepEqual(backendCandidates().pairs, []);
  assert.deepEqual(combineBackends({ hash: preview.hash, selections: [] }), { combined: [] });
  assert.throws(() => combineBackends({ hash: preview.hash, selections }), { status: 409 });
});

test("switching the backend is an ordinary versioned edit, and records and timings follow it", () => {
  const current = readEditableProfile(combinedId);
  const raw = JSON.parse(current.text);
  raw.studio.backend = "comfyui";
  saveEditableProfile(combinedId, JSON.stringify(raw, null, 2), {
    baseHash: current.hash,
    by: "admin-1",
  });
  assert.equal(profileStore().meta(combinedId).version, 2);
  assert.equal(getCustomWorkflow(`custom:${combinedId}`)?.backend, "comfyui");
  // Exact Repeat of a Radiance run still asks for Radiance, which the profile still defines.
  assert.equal(getCustomWorkflow(`custom:${combinedId}`, "radiance")?.backend, "radiance");

  const settings = generationSettings({
    profileId: `custom:${combinedId}`,
    profileBackend: "radiance",
  });
  assert.equal(settings.profileBackend, "radiance");
  assert.equal(generationSettings({ profileId: "custom:other" }).profileBackend, undefined);
  assert.equal(
    timingKey({ kind: "image", model: `custom:${combinedId}`, profileBackend: "comfyui" }),
    `image:custom:${combinedId}@comfyui`,
  );
});

test("MCP reruns a result on the backend Studio routes it to now, whichever one it ran on", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-backends-mcp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sent: Record<string, unknown>[] = [];
  const media = new McpMedia({
    dataDir: dir,
    publicUrl: "https://studio.example.test",
    async domainRequest(_method, route, body) {
      if (route.startsWith("/api/models"))
        return {
          status: 200,
          payload: {
            profiles: [
              {
                id: `custom:${combinedId}`,
                kind: "image",
                label: "Krea 2 Turbo · Fast",
                model: `custom:${combinedId}`,
                workflow: `custom:${combinedId}`,
                backend: "comfyui",
                backendOptions: [
                  { id: "comfyui", label: "ComfyUI", ready: true },
                  {
                    id: "radiance",
                    label: "Radiance",
                    ready: true,
                    profile: {
                      id: `custom:${combinedId}`,
                      kind: "image",
                      label: "Krea 2 Turbo · Fast",
                      family: "krea2",
                      model: `custom:${combinedId}`,
                      workflow: `custom:${combinedId}`,
                      backend: "radiance",
                      defaults: { width: 1536, height: 1536 },
                      capabilities: { steps: true },
                      mediaInputs: [],
                    },
                  },
                ],
                defaults: { width: 1024, height: 1024 },
                capabilities: { steps: true },
                mediaInputs: [],
              },
            ],
          },
        };
      if (route.startsWith("/api/estimate")) return { status: 200, payload: {} };
      const request = body as Record<string, unknown>;
      sent.push(request);
      return { status: 200, payload: { jobId: request.clientJobId } };
    },
  });
  const old: Parameters<typeof media.rerun>[1] = {
    id: "old",
    url: "/fixture.png",
    status: "done",
    type: "image",
    prompt: "a fox",
    settings: { profileId: `custom:${combinedId}`, profileBackend: "radiance" },
  };
  const current = (await media.profiles("image", "owner"))[0];
  const alternate = media.profileForBackend(
    {
      ...current,
      recipe: { conditioning: "Ref2VA", adapters: [] },
      editReferences: true,
      keepsCharacters: true,
      loraBase: { model: "previous-model", family: "krea2", accepts: true, maxRank: 16 },
      imageModes: { reference: { defaults: { cfg: 4 } } },
    },
    "radiance",
  );
  for (const field of ["recipe", "editReferences", "keepsCharacters", "loraBase", "imageModes"])
    assert.equal(Object.hasOwn(alternate!, field), false, field);
  const plan = await media.rerun("owner", old);
  assert.equal(plan.args.profile_id, `custom:${combinedId}`);
  assert.equal(Object.hasOwn(plan.args, "profile_backend"), false);
  await media.queue("owner", plan.args);
  assert.equal(sent.at(-1)!.profileBackend, "comfyui");
  assert.equal(sent.at(-1)!.width, 1024);
  const tuned = await media.rerun("owner", { ...old, settings: { ...old.settings, steps: 28 } });
  assert.equal(tuned.args.steps, 28);
});

test("a run with references or LoRAs leaves a default backend that takes none", () => {
  const backends = [
    { id: "comfyui", references: 1 },
    { id: "radiance", references: 0 },
  ];
  assert.equal(runBackend(backends, "radiance", false), "radiance");
  assert.equal(runBackend(backends, "radiance", true), "comfyui");
  // So does a run with LoRAs, which Radiance's IQ8R models refuse.
  assert.equal(runBackend(backends, "radiance", false, true), "comfyui");
  // Unless its Radiance backend takes LoRAs: a bf16 model, or one named for LoRA runs.
  const bf16 = [backends[0], { ...backends[1], loras: true }];
  assert.equal(runBackend(bf16, "radiance", false, true), "radiance");
});
