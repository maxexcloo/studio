import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { RouteAccount } from "../domain/direct-route.ts";
import type { ModelProfile } from "./models.ts";

// Point the data folder at a scratch tree before the modules read it.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "studio-model-catalogue-"));
process.env.STUDIO_DATA_DIR = path.join(scratch, "data");
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
// A worker that takes requests and never answers, as a parked one behind its service can.
const hung = http.createServer(() => {});
await new Promise<void>((resolve) => hung.listen(0, "127.0.0.1", resolve));
const hungUrl = `http://127.0.0.1:${(hung.address() as AddressInfo).port}`;
process.env.STUDIO_WORKERS = JSON.stringify([
  { id: "primary", url: hungUrl, capabilities: ["image", "models"] },
]);
test.after(() => {
  hung.closeAllConnections();
  hung.close();
});

const { userWorkflowsDir } = await import("../generation/custom-workflows.ts");
const { loraCatalogue } = await import("../lora/info.ts");
const {
  createModelCatalogue,
  dreamCatalogue,
  loraAllowed,
  modelsForAccount,
  withPreferredDefaults,
} = await import("./catalogue.ts");

test("the Library lists the model library's last known files, even from an old address, without waiting on it", () => {
  const info = { LoraLoader: { input: { required: { lora_name: [["kept.safetensors"]] } } } };
  const store = {
    workerModels: (id: string, url?: string) =>
      id === "primary" && url === undefined ? { info } : undefined,
    saveWorkerModels: () => {},
    profileOutcomes: () => [],
  };
  const latest = createModelCatalogue({ store }).libraryInventory({ refresh: true });
  assert.deepEqual(latest.info, info);
  assert.equal(latest.current, false);
});

test("a cached catalogue picks up an edited profile on its next poll", async (t) => {
  fs.mkdirSync(userWorkflowsDir, { recursive: true });
  const file = path.join(userWorkflowsDir, "catalogue-sample.json");
  t.after(() => fs.rmSync(file, { force: true }));
  const writeProfile = (name: string) => {
    fs.writeFileSync(
      `${file}.tmp`,
      JSON.stringify({
        studio: { id: "catalogue-sample", name, kind: "image" },
        graph: { 1: { class_type: "SaveImage", inputs: { filename_prefix: "studio" } } },
      }),
    );
    fs.renameSync(`${file}.tmp`, file);
  };
  const catalogue = createModelCatalogue({
    store: { workerModels: () => undefined, saveWorkerModels: () => {}, profileOutcomes: () => [] },
  });
  const label = async () => {
    const { models } = await catalogue.mediaModels(false, { wait: false });
    return models.profiles.find(({ id }) => id === "custom:catalogue-sample")?.label;
  };
  writeProfile("First");
  assert.equal(await label(), "First");
  writeProfile("Other");
  assert.equal(await label(), "Other");
});

test("uncensored LoRAs need Uncensored Models, in discovery and at admission", () => {
  loraCatalogue().edit("loras/explicit.safetensors", { uncensored: true });
  loraCatalogue().edit("loras/film.safetensors", { uncensored: false });
  const names = ["explicit.safetensors", "film.safetensors", "unknown.safetensors"];
  const models = {
    loras: names,
    profiles: [
      {
        id: "local",
        capabilities: { lora: true },
        options: { loras: names },
        backendOptions: [
          {
            id: "radiance",
            profile: { id: "local", capabilities: { lora: true }, options: { loras: names } },
          },
        ],
      },
    ],
  };
  const member = (uncensoredModels: boolean): NonNullable<RouteAccount> => ({
    authenticated: true,
    userId: "member",
    role: "user",
    allModels: true,
    generationProfiles: [],
    features: { loras: true, uncensoredModels },
  });
  const shown = (access: RouteAccount) =>
    modelsForAccount<(typeof models.profiles)[number], typeof models>(models, {
      studioAccount: access,
    });

  const limited = shown(member(false));
  assert.deepEqual(limited.loras, ["film.safetensors", "unknown.safetensors"]);
  assert.deepEqual(limited.profiles[0].options.loras, limited.loras);
  assert.deepEqual(limited.profiles[0].backendOptions[0].profile.options.loras, limited.loras);
  const disabled = shown({ ...member(false), features: { loras: false } });
  assert.equal(disabled.profiles[0].backendOptions[0].profile.capabilities.lora, false);
  assert.deepEqual(disabled.profiles[0].backendOptions[0].profile.options.loras, []);
  assert.equal(loraAllowed(member(false))("explicit.safetensors"), false);

  assert.deepEqual(shown(member(true)).loras, names);
  // An administrator who turned Uncensored Models off for their own use sees what a member would.
  assert.deepEqual(shown({ ...member(true), role: "administrator" }).loras, names);
  assert.deepEqual(shown({ ...member(false), role: "administrator" }).loras, limited.loras);
  assert.equal(loraAllowed(undefined)("explicit.safetensors"), true);
});

test("Dream offers ready local and cloud profiles the composer offers, unless their worker was stopped", () => {
  const { profiles, defaults } = dreamCatalogue({
    defaults: { imageModel: "grok-image", videoModel: "wan" },
    profiles: [
      { id: "grok-image", kind: "image" },
      // A worker that answered too slowly leaves its profiles Offline; they still run.
      { id: "flux", kind: "image", availability: "offline" },
      { id: "krea", kind: "image", ready: false },
      { id: "wan", kind: "video", availability: "parked" },
    ],
  });
  assert.deepEqual(
    profiles.map((profile) => profile.id),
    ["grok-image", "flux"],
  );
  assert.deepEqual(defaults, { imageModel: "grok-image", videoModel: undefined });
});

test("default profiles sit on their default model's side while it can run, otherwise the other with a note", (t) => {
  const keys = ["STUDIO_DEFAULT_IMAGE_PROFILE", "STUDIO_VIDEO_SECONDS"];
  t.after(() => {
    for (const key of keys) delete process.env[key];
  });
  const model = (
    profile: Pick<ModelProfile, "id" | "label" | "kind" | "availability" | "backend">,
  ): ModelProfile => ({
    model: "",
    workflow: "",
    family: "",
    capabilities: {},
    constraints: {},
    defaults: {},
    description: "",
    options: {},
    ...profile,
  });
  const models: { defaults: { imageModel: string; videoModel: string }; profiles: ModelProfile[] } =
    {
      defaults: { imageModel: "flux", videoModel: "wan" },
      profiles: [
        model({ id: "grok-image", label: "Grok Image", kind: "image" }),
        model({ id: "flux", label: "Flux", kind: "image" }),
        model({ id: "krea", label: "Krea", kind: "image" }),
        model({ id: "grok-video", label: "Grok Video", kind: "video" }),
        model({ id: "wan", label: "Wan", kind: "video", availability: "parked" }),
      ],
    };
  const local = withPreferredDefaults(models);
  assert.deepEqual(local.defaults, { imageModel: "flux", videoModel: "grok-video" });
  assert.deepEqual(local.defaultNotes, {
    video: "No local video model is running, so this runs in the cloud.",
  });
  // Studio's default model decides the side its kind runs on.
  process.env.STUDIO_DEFAULT_IMAGE_PROFILE = "krea";
  assert.equal(withPreferredDefaults(models).defaults.imageModel, "krea");
  process.env.STUDIO_DEFAULT_IMAGE_PROFILE = "grok-image";
  assert.deepEqual(withPreferredDefaults(models).defaults, {
    imageModel: "grok-image",
    videoModel: "grok-video",
  });
  process.env.STUDIO_VIDEO_SECONDS = "8";
  const sized = withPreferredDefaults(models);
  const videoDefaults = { videoSeconds: 8 };
  assert.deepEqual(
    sized
      .profiles!.filter(({ kind }) => kind === "video")
      .map(({ videoPreference }) => videoPreference),
    [videoDefaults, videoDefaults],
  );
  assert.equal(sized.profiles![0].videoPreference, undefined);
  assert.equal(models.profiles[3].videoPreference, undefined);
  // Without a cloud profile for the account, a cloud default gives way to a local one.
  const noCloud = withPreferredDefaults({
    ...models,
    profiles: models.profiles.filter((profile) => !profile.id.startsWith("grok")),
  });
  assert.equal(noCloud.defaults.imageModel, "flux");
  assert.match(
    noCloud.defaultNotes.image!,
    /No cloud image model is available, so this runs locally/,
  );
  // With nothing that can run, the deployment's default stays and its jobs wait.
  assert.equal(noCloud.defaults.videoModel, "wan");
  assert.equal(noCloud.defaultNotes.video, undefined);
  // Where the deployment's default can't run, a profile on Radiance comes before the rest.
  delete process.env.STUDIO_DEFAULT_IMAGE_PROFILE;
  const parked = withPreferredDefaults({
    ...models,
    profiles: [
      ...models.profiles.filter((profile) => profile.id !== "flux"),
      model({ id: "radiant", label: "Radiant", kind: "image", backend: "radiance" }),
    ],
  });
  assert.equal(parked.defaults.imageModel, "radiant");
});
