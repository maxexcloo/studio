import fs from "node:fs";
import path from "node:path";

import { withPngText } from "../gallery/png-text.ts";
import { appVersion } from "../persistence/data-dir.ts";
import { writeBytesFileAsync } from "../persistence/json-store.ts";
import { mediaFile, mediaParams } from "../persistence/media-paths.ts";

/**
 * Civitai-ready PNGs, always on.
 *
 * ComfyUI saves its graph in every PNG, which Civitai does not read. Each new
 * PNG from the gallery also gets the "parameters" text
 * AUTOMATIC1111 writes: the prompt with its LoRAs as <lora:name:weight>, the
 * negative prompt, then steps, sampler, CFG, seed, size and model. Civitai
 * reads that to fill in an upload and link the model and LoRAs by hash.
 *
 * It is written into the stored file in Studio media right after a run, so the
 * file you download or share carries it.
 */

/* ------------------------------------------------------------ Names */

const samplerNames: Record<string, string> = {
  euler: "Euler",
  euler_ancestral: "Euler a",
  heun: "Heun",
  dpm_2: "DPM2",
  dpm_2_ancestral: "DPM2 a",
  lms: "LMS",
  dpm_fast: "DPM fast",
  dpm_adaptive: "DPM adaptive",
  dpmpp_2s_ancestral: "DPM++ 2S a",
  dpmpp_sde: "DPM++ SDE",
  dpmpp_2m: "DPM++ 2M",
  dpmpp_2m_sde: "DPM++ 2M SDE",
  dpmpp_3m_sde: "DPM++ 3M SDE",
  ddim: "DDIM",
  uni_pc: "UniPC",
  lcm: "LCM",
};

const scheduleNames: Record<string, string> = {
  karras: "Karras",
  exponential: "Exponential",
  sgm_uniform: "SGM Uniform",
  simple: "Simple",
  beta: "Beta",
  ddim_uniform: "DDIM Uniform",
  kl_optimal: "KL Optimal",
};

/** ComfyUI's sampler as AUTOMATIC1111 names it, where there is a name for it. */
function a1111Sampler(sampler = "") {
  return samplerNames[sampler] || String(sampler || "");
}

function stem(name = "") {
  return path
    .basename(String(name || "").replace(/\\/g, "/"))
    .replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|sft)$/i, "");
}

function field(value: unknown) {
  const text = String(value);
  return /[,:"]/.test(text) ? JSON.stringify(text) : text;
}

type ParametersBody = {
  loras?: unknown;
  prompt?: unknown;
  negative?: unknown;
  modelName?: string;
  model?: string;
  steps?: unknown;
  sampler?: string;
  scheduler?: string;
  cfg?: unknown;
  seed?: unknown;
  width?: unknown;
  height?: unknown;
  referenceAssets?: readonly unknown[];
  denoise?: unknown;
};
type Dimensions = { width?: number; height?: number };
type Output = { url?: string; type?: string; seed?: unknown };
type PngOptions = Dimensions & { hashes?: Record<string, string> };

/**
 * The A1111 "parameters" text for one image. `hashes` maps a model or LoRA
 * file name to its AutoV2 hash (first ten hex digits of its SHA-256), for
 * those already worked out.
 */
export function parametersText(
  body: ParametersBody = {},
  { width = 0, height = 0, hashes = {} }: PngOptions = {},
) {
  const loras = (Array.isArray(body.loras) ? body.loras : []).filter(
    (lora) => lora?.name && lora.enabled !== false,
  );
  const loraTags = loras.map(
    (lora) => `<lora:${stem(lora.name)}:${Number(Number(lora.strength ?? 0.7).toFixed(2))}>`,
  );
  const prompt = [String(body.prompt || "").trim(), ...loraTags].filter(Boolean).join(" ");
  const lines = [prompt];
  if (String(body.negative || "").trim())
    lines.push(`Negative prompt: ${String(body.negative).trim()}`);
  const modelFile = body.modelName || body.model || "";
  const settings: [string, string | number][] = [];
  if (Number(body.steps) > 0) settings.push(["Steps", Number(body.steps)]);
  if (body.sampler) settings.push(["Sampler", a1111Sampler(body.sampler)]);
  if (body.scheduler && body.scheduler !== "normal")
    settings.push(["Schedule type", scheduleNames[body.scheduler] || body.scheduler]);
  if (Number(body.cfg) > 0) settings.push(["CFG scale", Number(body.cfg)]);
  if (/^\d+$/.test(String(body.seed ?? "").trim()))
    settings.push(["Seed", String(body.seed).trim()]);
  const w = Number(width || body.width || 0);
  const h = Number(height || body.height || 0);
  if (w && h) settings.push(["Size", `${w}x${h}`]);
  if (modelFile && hashes[modelFile]) settings.push(["Model hash", hashes[modelFile]]);
  if (modelFile && !String(modelFile).startsWith("custom:"))
    settings.push(["Model", stem(modelFile)]);
  const hasReference = Boolean(body.referenceAssets?.length);
  if (hasReference && Number(body.denoise) > 0 && Number(body.denoise) < 1)
    settings.push(["Denoising strength", Number(body.denoise)]);
  const loraHashes = loras
    .filter((lora) => hashes[lora.name])
    .map((lora) => `${stem(lora.name)}: ${hashes[lora.name]}`);
  if (loraHashes.length) settings.push(["Lora hashes", loraHashes.join(", ")]);
  if (appVersion) settings.push(["Version", `Studio ${appVersion}`]);
  if (settings.length)
    lines.push(settings.map(([key, value]) => `${key}: ${field(value)}`).join(", "));
  return lines.join("\n");
}

/* ------------------------------------------------------------ Writing */

function outputFile(output?: Output | null) {
  const media = mediaParams(output?.url);
  return media ? mediaFile(media.filename, media.subfolder) : null;
}

/**
 * Writes the parameters text into a run's PNGs in Studio media, all of them at
 * once and without holding up the server. A file that is not a PNG is left as
 * it is. Never rejects: a run's images matter more than their tags. Resolves to
 * how many it wrote.
 */
export async function writeCivitaiParameters(
  outputs: readonly (Output | null)[] | null | undefined,
  body: ParametersBody,
) {
  const files = (outputs || [])
    .filter((output) => output?.type !== "video")
    .map((output) => ({ file: outputFile(output), seed: output?.seed ?? body.seed }))
    .filter((entry): entry is { file: string; seed: unknown } =>
      Boolean(entry.file && /\.png$/i.test(entry.file)),
    );
  const results = await Promise.all(
    files.map(async ({ file, seed }) => {
      try {
        const buffer = await fs.promises.readFile(file);
        const width = buffer.length > 24 ? buffer.readUInt32BE(16) : 0;
        const height = buffer.length > 24 ? buffer.readUInt32BE(20) : 0;
        const next = withPngText(
          buffer,
          "parameters",
          parametersText({ ...body, seed }, { width, height }),
        );
        if (!next) return false;
        await writeBytesFileAsync(file, next);
        return true;
      } catch {
        // Read-only folder, or the file moved: it simply goes without.
        return false;
      }
    }),
  );
  return results.filter(Boolean).length;
}
