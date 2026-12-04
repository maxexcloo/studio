import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-profile-radiance-"));
process.env.STUDIO_DATA_DIR = temporary;
const { addRadianceBackend, radianceConversions, resolveFineTune, withRadianceBackend } =
  await import("./radiance.ts");
const { metadataFromJson, userWorkflowsDir } = await import("../generation/custom-workflows.ts");
const { readEditableProfile } = await import("./editor.ts");
test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));

const id = "image-fine-tune-fast";
const profile = {
  studio: {
    id,
    name: "Fine Tune · Fast · 8 Steps · 1 Reference",
    kind: "image",
    family: "krea2",
    uncensored: true,
    aspectPolicy: "manual",
    aspectRatios: [],
    capabilities: { lora: true, steps: true, startImage: true, imageToImage: true },
    controls: { prompt: { node: "4", input: "text" }, startImage: { node: "6", input: "image" } },
    defaults: { model: "fine-tune.safetensors", width: 864, height: 1152, steps: 8, count: 2 },
    mediaInputs: [{ id: "reference", kind: "image", control: { node: "6", input: "image" } }],
    loraStack: { adapter: "rgthree-power-v1", node: "91", max: 8 },
  },
  graph: {
    1: { class_type: "UNETLoader", inputs: { unet_name: "fine-tune.safetensors" } },
    4: { class_type: "CLIPTextEncode", inputs: { text: "" } },
    6: { class_type: "LoadImage", inputs: { image: "" } },
    9: { class_type: "SaveImage", inputs: { images: ["4", 0] } },
  },
};
fs.mkdirSync(userWorkflowsDir, { recursive: true });
fs.writeFileSync(path.join(userWorkflowsDir, `${id}.json`), JSON.stringify(profile));

test("a converted model joins the profile as a text-only Radiance backend", () => {
  const raw = JSON.parse(withRadianceBackend(profile, "fine-tune-iq8r"));
  assert.equal(raw.studio.backend, "radiance");
  assert.equal(raw.studio.uncensored, true);
  const comfyui = metadataFromJson(raw, `${id}.json`, { backend: "comfyui" });
  assert.equal(comfyui.mediaInputs.length, 1);
  const radiance = metadataFromJson(raw, `${id}.json`, { backend: "radiance" });
  assert.equal(radiance.defaults.model, "fine-tune-iq8r");
  assert.deepEqual([radiance.defaults.width, radiance.defaults.height], [864, 1152]);
  assert.deepEqual(radiance.mediaInputs, []);
  assert.equal(raw.studio.backends.radiance.graph[1].class_type, "RadianceImageGenerate");
  assert.equal(radiance.loraStack!.adapter, "radiance-tags-v1");
  // A converted profile converts again from its ComfyUI backend, replacing the Radiance one.
  const again = JSON.parse(withRadianceBackend(raw, "fine-tune-v2-iq8r"));
  assert.deepEqual(Object.keys(again.studio.backends), ["comfyui", "radiance"]);
  assert.deepEqual(again.studio.backends.comfyui, raw.studio.backends.comfyui);
  assert.equal(
    metadataFromJson(again, `${id}.json`, { backend: "radiance" }).defaults.model,
    "fine-tune-v2-iq8r",
  );
  assert.throws(
    () => withRadianceBackend({ ...profile, studio: { ...profile.studio, family: "flux2" } }, "x"),
    /Only Krea 2/,
  );
});

test("Civitai links resolve to one exact file, preferring bf16", async () => {
  const file = (fileId: number, fp: string, primary = false) => ({
    id: fileId,
    name: `fine-tune-${fp}.safetensors`,
    type: "Model",
    primary,
    metadata: { fp },
    hashes: { SHA256: String(fileId).repeat(64).slice(0, 64) },
    sizeKB: 1,
  });
  const version = {
    id: 20,
    modelId: 10,
    model: { name: "Fine Tune", type: "Checkpoint" },
    files: [file(1, "fp8", true), file(2, "bf16")],
  };
  const json = async (pathname: string) =>
    pathname === "models/10" ? { modelVersions: [{ id: 20 }] } : version;
  const chosen = await resolveFineTune("https://civitai.com/models/10", { json });
  assert.equal(chosen.url, "https://civitai.com/api/download/models/20?fileId=2");
  const exact = await resolveFineTune("https://civitai.com/api/download/models/20?fileId=1", {
    json,
  });
  assert.equal(exact.sha256, "1".repeat(64));
});

test("a finished conversion adds the backend once and clears the worker", async () => {
  type Worker = NonNullable<NonNullable<Parameters<typeof radianceConversions>[0]>["worker"]>;
  type Start = Extract<Parameters<Worker>[0], { action: "start" }>;
  const calls: Parameters<Worker>[0][] = [];
  type Conversion = NonNullable<Awaited<ReturnType<Worker>>["conversion"]>;
  let conversion: Conversion | null = null;
  let dualGpu = true;
  const applied: [string, string, string][] = [];
  const conversions = radianceConversions({
    dualGpu: () => dualGpu,
    pollMs: 60_000,
    resolve: async () => ({ url: "https://civitai.com/x", bytes: 5, sha256: "a".repeat(64) }),
    apply: async (...args) => applied.push(args),
    worker: async (body) => {
      calls.push(body);
      if (body.action === "start")
        conversion = {
          name: body.name,
          status: "running",
          stage: "base",
          note: body.note,
          bytes: 0,
          totalBytes: 5,
          error: "",
        };
      if (body.action === "clear") conversion = null;
      return { conversion };
    },
  });
  const started = await conversions.start(id, { url: "link", name: "fine-tune-iq8r", by: "Admin" });
  assert.equal(started.conversion!.status, "running");
  assert.deepEqual(Object.keys((calls[0] as Start).tokens).sort(), ["civitai", "hf"]);
  assert.equal((calls[0] as Start).size, 5);
  assert.equal((calls[0] as Start).dualGpu, true);
  conversion = { ...conversion!, status: "done" };
  const [first, second] = await Promise.all([conversions.state(), conversions.state()]);
  assert.deepEqual(applied, [[id, "fine-tune-iq8r", "Admin"]]);
  assert.equal(first.conversion!.applied, true);
  assert.equal(second.conversion!.applied, true);
  assert.equal(calls.at(-1)!.action, "clear");
  assert.equal((await conversions.state()).conversion!.status, "done");
  await assert.rejects(
    conversions.start("missing-profile", { url: "link", name: "x" }),
    /not found/,
  );
  // The profile file itself is untouched until the worker reports the model installed.
  assert.equal(JSON.parse(readEditableProfile(id).text).studio.backends, undefined);
  dualGpu = false;
  await conversions.start(id, { url: "link", name: "fine-tune-iq8r", by: "Admin" });
  assert.equal((calls.at(-1) as Start).dualGpu, false);
  conversion = null;
  assert.match((await conversions.state()).conversion!.error!, /worker restarted/);
  const saved = addRadianceBackend(id, "fine-tune-iq8r", "Admin");
  assert.deepEqual(Object.keys(JSON.parse(saved.text).studio.backends), ["comfyui", "radiance"]);
});
