import { Agent, FormData, fetch as undiciFetch } from "undici";

import { maxImageCount } from "../../shared/resolution.ts";
/**
 * Radiance as a worker: Studio calls its OpenAI-style media API directly. A profile's Radiance
 * backend stays a one-node graph (RadianceImageGenerate or RadianceVideoGenerate beside its save
 * node) whose inputs Studio fills like any other; `imageRequest` and `videoRequest` turn that
 * node into the request. One Radiance process serves every model in its config, loading and
 * parking them itself, and reports each model's state on /v1/models.
 */

type Values = Record<string, any>;
interface RadianceModel {
  id: string;
  /** cold, loading, resident, closing, parked or failed. */
  state: string;
  loads?: number;
  tp?: number;
  capabilities?: { video_guide_audio?: boolean };
}
interface RadianceVideo {
  id: string;
  status: string;
  progress?: number;
  steps_done?: number;
  steps_total?: number;
  error?: { code?: string; message?: string } | string;
}
interface RadianceFile {
  field: string;
  bytes: Uint8Array;
  format?: "mp4" | "wav";
}

export const radianceImageNode = "RadianceImageGenerate";
export const radianceVideoNode = "RadianceVideoGenerate";
export const radianceSizeStep = 32;
const radianceImageSizeStep = 16;
const isMossImage = (model: string) => /^(?:moss-image|kromoss|juggernaut-moss)(?:-|$)/.test(model);
const isFlux3Image = (model: string) => /^flux-3-(?:image-)?klein(?:-|$)/.test(model);

/** Radiance's MOSS and FLUX 3 architectures expose one and four image lanes respectively. */
export function radianceImageBatchSize(model: unknown, family: unknown) {
  if (family === "moss_image" || isMossImage(String(model))) return 1;
  if (family === "flux3" || isFlux3Image(String(model))) return 4;
  return maxImageCount;
}
export const isRadianceNode = (classType: unknown) =>
  classType === radianceImageNode || classType === radianceVideoNode;

export function radianceNodeSizeStep(classType: unknown, model: unknown) {
  if (!isRadianceNode(classType)) return 0;
  const id = String(model);
  return classType === radianceImageNode && (isMossImage(id) || isFlux3Image(id))
    ? radianceImageSizeStep
    : radianceSizeStep;
}

const fps = 24;
/** H3 Quality, the 50-step H3. */
const isH3Quality = (model: string) => /^minimax-h3/i.test(model);

/**
 * Each video model's canvas and frame grid at 24 fps: H3 makes up to 1344 × 768 of area in 17n + 5
 * frames from 5.17 s, to the clip Kubelab caps its rows at (FastH3 12.25 s, H3 Quality 8 s);
 * LTX-2.5 makes up to 1920 × 1088 in 8n + 1 frames (0.71 to 6.7 s).
 */
export function radianceVideoLimits(model: string) {
  return isLtx(model)
    ? {
        maxPixels: 1920 * 1088,
        frames: { min: 17, max: 161, step: 8, offset: 1 },
        ...(isDistilledLtx(model) ? { upscale: { abovePixels: 960 * 544, step: 64 } } : {}),
      }
    : {
        maxPixels: 1344 * 768,
        frames: { min: 124, max: isH3Quality(model) ? 192 : 294, step: 17, offset: 5 },
      };
}
const maxVideoReferences = 9;
const maxClipReferences = 3;
const maxImageReferences = 10;
const maxVideoBytes = 2 * 1024 ** 3;

/** FastH3, H3 distilled to eight steps, with no LoRA slot. */
export const isFastH3 = (model: string) => model.toLowerCase().includes("fasth3");
/** LTX-2.5: text or a first frame to video; the distilled release runs only its eight steps. */
const isLtx = (model: string) => model.toLowerCase().startsWith("ltx-");
const isDistilledLtx = (model: string) => isLtx(model) && model.toLowerCase().includes("distilled");
export const fixedVideoSteps = (model: string) =>
  isFastH3(model) || isDistilledLtx(model) ? 8 : undefined;

/**
 * Qwen and Noct limits, shared by their profiles and requests. A one-GPU IQ8R entry's 8192-token
 * cache holds three references at 1344; its two-GPU `-refs` twin holds four at the native 2048,
 * and validation.ts moves a run one card can't hold there where the worker lists it.
 */
export function radianceImageLimits(model: string) {
  if (!/^(qwen-image-2\.1-|noctq-)/.test(model))
    return { maxSide: 2048, maxReferences: isMossImage(model) ? 0 : maxImageReferences };
  if (model.endsWith("-refs")) return { maxSide: 2048, maxReferences: 4 };
  return { maxSide: 1344, maxReferences: model.endsWith("-iq8r") ? 3 : 4 };
}

/** Whether an entry draws this size with these references without shrinking or refusing them. */
export function radianceImageFits(
  model: string,
  width: number,
  height: number,
  references: number,
) {
  const { maxSide, maxReferences } = radianceImageLimits(model);
  return Math.max(width, height) <= maxSide && references <= maxReferences;
}

/** The worker's registered two-card aliases for a single-card image model, in routing order. */
export function radianceDualGpuAliases(
  model: string,
  models: readonly Pick<RadianceModel, "id" | "tp">[] = [],
) {
  if (!models.some(({ id, tp }) => id === model && tp === 1)) return [];
  return [`${model}-fast`, `${model}-refs`].filter((alias) =>
    models.some(({ id, tp }) => id === alias && tp === 2),
  );
}

/**
 * Studio's CFG follows diffusers, uncond + s (cond - uncond), where 1 is unguided. Radiance's
 * Krea 2 architecture (Krea 2 and its fine-tunes) reads guidance in its card's terms,
 * cond + s (cond - uncond), where 0 is unguided, so that family's scale is one lower.
 */
function radianceGuidance(cfg: number, family: string) {
  return family === "krea2" ? Math.max(0, cfg - 1) : cfg;
}

export function radianceSongGuide(models: RadianceModel[] | undefined, id: string) {
  return (
    models?.some((model) => model.id === id && model.capabilities?.video_guide_audio === true) ??
    false
  );
}

/** A nonresident model can omit its capabilities while keeping the same load counter. */
export function retainRadianceSongGuides(
  models: RadianceModel[],
  previous: RadianceModel[] = [],
): RadianceModel[] {
  const observed = new Map(previous.map((model) => [model.id, model]));
  return models.map((model) => {
    const old = observed.get(model.id);
    if (
      model.state !== "resident" &&
      model.capabilities?.video_guide_audio === undefined &&
      model.loads &&
      old?.loads === model.loads &&
      old.capabilities?.video_guide_audio === true
    )
      return {
        ...model,
        capabilities: { ...model.capabilities, video_guide_audio: true },
      };
    return model;
  });
}

/**
 * What the two nodes take, in ComfyUI's node-list shape, so a Radiance worker's catalogue reads
 * like any worker's: their `model` lists every model the process serves.
 */
export function radianceInfo(models: RadianceModel[], loras: string[] = []) {
  const names = models.map((model) => model.id).sort();
  const node = (required: Values, optional: Values, output: string[]) => ({
    input: { required, optional },
    input_order: { required: Object.keys(required), optional: Object.keys(optional) },
    output,
    output_node: false,
  });
  const references = (count: number) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`images.image_${index + 1}`, ["IMAGE"]]),
    );
  const seed = ["INT", { default: 1, min: 0, max: 2 ** 53 - 1 }];
  return {
    [radianceImageNode]: node(
      {
        model: [names],
        prompt: ["STRING", { multiline: true }],
        negative_prompt: ["STRING", { default: "", multiline: true }],
        width: ["INT", { default: 1024, min: 64, max: 2048, step: radianceImageSizeStep }],
        height: ["INT", { default: 1024, min: 64, max: 2048, step: radianceImageSizeStep }],
        steps: ["INT", { default: 8, min: 1, max: 80 }],
        cfg: ["FLOAT", { default: 1, min: 1, max: 10, step: 0.1 }],
        seed,
        count: ["INT", { default: 1, min: 1, max: 8 }],
      },
      {
        ...references(maxImageReferences),
        loras: ["STRING", { default: "[]" }],
        rebalance: [["off", "legacy", "balanced", "detail", "subtle"], { default: "off" }],
      },
      ["IMAGE"],
    ),
    [radianceVideoNode]: node(
      {
        model: [names],
        prompt: ["STRING", { multiline: true }],
        width: ["INT", { default: 1344, min: 256, max: 2048, step: radianceSizeStep }],
        height: ["INT", { default: 768, min: 256, max: 2048, step: radianceSizeStep }],
        // Each model's own grid narrows this (radianceVideoLimits).
        frames: ["INT", { default: 192, min: 17, max: 345, step: 1 }],
        steps: ["INT", { default: 50, min: 1, max: 65 }],
        latent_upscale: ["INT", { default: 1, min: 1, max: 4 }],
        upscale_refine_steps: ["INT", { default: 0, min: 0, max: 65 }],
        seed,
      },
      {
        ...references(maxVideoReferences),
        loras: ["STRING", { default: "[]" }],
        negative_prompt: ["STRING", { default: "", multiline: true }],
        cfg: ["FLOAT", { default: 1, min: 1, max: 10, step: 0.1 }],
      },
      ["VIDEO", "AUDIO"],
    ),
    // The shared model library's last installed inventory, for Studio's stack validation.
    LoraLoader: node(
      {
        lora_name: [[...loras].sort()],
        strength_model: ["FLOAT", { default: 0.7, min: -100, max: 100, step: 0.01 }],
      },
      {},
      [],
    ),
    // The reference loaders and save nodes beside them, which Studio handles itself.
    LoadImage: node({ image: [[], { image_upload: true }] }, {}, ["IMAGE", "MASK"]),
    SaveImage: node({ images: ["IMAGE"], filename_prefix: ["STRING", {}] }, {}, []),
    SaveVideo: node({ video: ["VIDEO"], filename_prefix: ["STRING", {}] }, {}, []),
  };
}

/** The node's LoRA stack (a JSON list of {name, strength}) as Radiance's `loras` field. */
function radianceLoras(value: unknown) {
  const stack = JSON.parse(String(value || "[]"));
  if (!Array.isArray(stack)) throw new Error("The LoRA stack must be a JSON list.");
  return stack.map((item: Values) => ({
    // Radiance names a LoRA by its path under the LoRA folder, without the extension.
    name: String(item?.name || "").replace(/\.safetensors$/i, ""),
    weight: Number(item?.strength ?? 1),
  }));
}

function form(fields: Values, files: RadianceFile[]) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields))
    body.set(key, typeof value === "string" ? value : JSON.stringify(value));
  for (const { field, bytes, format } of files) {
    const type = format === "wav" ? "audio/wav" : format === "mp4" ? "video/mp4" : "image/png";
    body.append(field, new Blob([new Uint8Array(bytes)], { type }), `${field}.${format ?? "png"}`);
  }
  return body;
}

/**
 * A RadianceImageGenerate node's request for a profile of `family`; references (PNG or JPEG bytes,
 * in order) make it an edit, and `mask` (alpha below 128 may change) repaints part of the first.
 */
export function imageRequest(
  values: Values,
  references: Uint8Array[] = [],
  family = "",
  { mask, transparent = false }: { mask?: Uint8Array | null; transparent?: boolean } = {},
) {
  const model = String(values.model || "");
  const limits = radianceImageLimits(model);
  const step = radianceNodeSizeStep(radianceImageNode, model);
  if (!String(values.prompt || "").trim()) throw new Error("Enter an image prompt.");
  if (Number(values.width) % step || Number(values.height) % step)
    throw new Error(`Image dimensions must be multiples of ${step}.`);
  // A size past the model's longest side shrinks to fit its grid, keeping its shape.
  const scale = Math.min(1, limits.maxSide / Math.max(Number(values.width), Number(values.height)));
  const [width, height] = [values.width, values.height].map(
    (side) => Math.floor((Number(side) * scale) / step) * step,
  );
  const body: Values = {
    model,
    prompt: values.prompt,
    size: `${width}x${height}`,
    seed: Number(values.seed),
    n: Number(values.count) || 1,
    output_format: "png",
    response_format: "b64_json",
  };
  const loras = radianceLoras(values.loras);
  if (loras.length) body.loras = loras;
  // Krea 2's text-tap rebalance; Radiance refuses it for other models.
  if (values.rebalance && values.rebalance !== "off") body.rebalance = values.rebalance;
  // Send the profile's exact schedule and off value; omission uses the model's own CFG default.
  // A fixed-step profile has no steps, so the model keeps its own schedule.
  const steps = Number(values.steps);
  if (steps > 0) body.num_inference_steps = steps;
  body.guidance_scale = radianceGuidance(Number(values.cfg), family);
  body.negative_prompt = String(values.negative_prompt || "");
  if (transparent) body.background = "transparent";
  if (!references.length) return { route: "/v1/images/generations", body };
  if (!limits.maxReferences) throw new Error("This Radiance model does not take reference images.");
  if (references.length > limits.maxReferences)
    throw new Error(`This Radiance model takes up to ${limits.maxReferences} reference images.`);
  return {
    route: "/v1/images/edits",
    body: form(body, [
      ...references.map((bytes) => ({ field: "image[]", bytes })),
      ...(mask ? [{ field: "mask", bytes: mask }] : []),
    ]),
  };
}

/** Radiance rounds seconds up to the frame grid, so this stays just below the exact frame time. */
function seconds(frames: number) {
  return frames % fps
    ? (Math.floor((frames / fps) * 1000) / 1000).toFixed(3)
    : String(frames / fps);
}

/** MiniMax H3's required opening line for a clip pinned to a start and/or end frame. */
function h3AlignmentLine(prompt: string, frames: number, start: boolean, end: boolean) {
  const last = (frames / fps).toFixed(2);
  const line =
    start && end
      ? `How the reference pictures align with the target video \u2014 Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the ${last}-second mark of the target video.`
      : start
        ? "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced."
        : `How the reference pictures align with the target video \u2014 <Picture 1> (from [Shot 1]) aligns with the ${last}-second mark of the target video.`;
  return prompt.includes(line) ? prompt : `${line}\n\n${prompt}`;
}

/**
 * A video size within the model's area on the 32-pixel grid, keeping its shape: a preset sized for
 * another model's area (1:1 as 1024 × 1024 on H3) shrinks to fit rather than being refused.
 */
function videoSize(width: number, height: number, maxPixels: number) {
  if (width * height <= maxPixels) return [width, height];
  const scale = Math.sqrt(maxPixels / (width * height));
  return [width, height].map(
    (side) => Math.floor((side * scale) / radianceSizeStep) * radianceSizeStep,
  );
}

export function checkGuideFrame(
  frame: unknown,
  frames: number,
): asserts frame is number | undefined {
  if (
    frame !== undefined &&
    (typeof frame !== "number" || !Number.isInteger(frame) || frame < -frames || frame >= frames)
  )
    throw new Error(`Guide Frame must be from ${-frames} to ${frames - 1} for this video.`);
}

/**
 * A reference as its slot gives it: a picture with its role (start, end or, otherwise,
 * reference), a video clip with its soundtrack (WAV) when it has one, or a standalone sound (WAV).
 */
interface RadianceReference {
  bytes: Uint8Array;
  role?: string;
  kind?: "image" | "video" | "audio";
  sound?: Uint8Array | null;
}

/**
 * A RadianceVideoGenerate node's request: its fields and media parts. H3 takes a first and last
 * frame, or ref2va's references: up to nine pictures, three clips and three sounds. LTX-2.5 takes a
 * first frame.
 */
export function videoRequest(
  values: Values,
  images: RadianceReference[] = [],
  audioGuide?: { bytes: Uint8Array; frame?: number },
) {
  const model = String(values.model || "");
  const limits = radianceVideoLimits(model);
  let [width, height] = videoSize(Number(values.width), Number(values.height), limits.maxPixels);
  const frames = Number(values.frames);
  let latentUpscale = Number(values.latent_upscale) || 1;
  // Distilled LTX-2.5 draws 960 × 544 itself and reaches larger sizes (to 1920 × 1088) through its
  // latent upsampler, whose sides are multiples of 64.
  const upscale = limits.upscale;
  if (upscale && width * height > upscale.abovePixels) {
    latentUpscale = 2;
    [width, height] = [width, height].map((side) => Math.floor(side / upscale.step) * upscale.step);
  }
  const refineSteps = Number(values.upscale_refine_steps) || 0;
  const { min, max, step, offset } = limits.frames;
  if (!String(values.prompt || "").trim()) throw new Error("Enter a video prompt.");
  if (width % radianceSizeStep || height % radianceSizeStep)
    throw new Error("Video dimensions must be multiples of 32.");
  if ((frames - offset) % step || frames < min || frames > max)
    throw new Error(
      `Video frames must follow the ${step}n + ${offset} grid, from ${min} to ${max}.`,
    );
  if (![1, 2, 4].includes(latentUpscale) || (isLtx(model) && latentUpscale > 2))
    throw new Error(`Latent upscale must be 1 (off) or 2${isLtx(model) ? "" : " or 4"}.`);
  const pictures = images.filter((image) => (image.kind || "image") === "image");
  const clips = images.filter((image) => image.kind === "video");
  const sounds = images.filter((image) => image.kind === "audio");
  const start = pictures.filter((image) => image.role === "start");
  const end = pictures.filter((image) => image.role === "end");
  const references = pictures.filter((image) => !["start", "end"].includes(image.role || ""));
  const referenceParts = references.length + clips.length + sounds.length;
  if (start.length > 1 || end.length > 1) throw new Error("Choose one start and one end frame.");
  if (isLtx(model) && (end.length || referenceParts))
    throw new Error("LTX-2.5 starts from a first frame only.");
  if ((start.length || end.length) && referenceParts)
    throw new Error("Use start and end frames or references, not both.");
  if (references.length > maxVideoReferences)
    throw new Error(`H3 takes up to ${maxVideoReferences} reference images.`);
  if (clips.length > maxClipReferences || sounds.length > maxClipReferences)
    throw new Error(
      `H3 takes up to ${maxClipReferences} reference videos and ${maxClipReferences} sounds.`,
    );
  // Each kind is numbered from 1 in slot order: Radiance refuses gaps.
  const files: RadianceFile[] = [
    ...start.map(({ bytes }) => ({
      field: isLtx(model) ? "input_reference" : "first_frame",
      bytes,
    })),
    ...end.map(({ bytes }) => ({ field: "last_frame", bytes })),
    ...references.map(({ bytes }, index) => ({ field: `ref_image_${index + 1}`, bytes })),
    ...clips.flatMap(({ bytes, sound }, index): RadianceFile[] => [
      { field: `ref_video_${index + 1}`, bytes, format: "mp4" },
      ...(sound
        ? [{ field: `ref_video_audio_${index + 1}`, bytes: sound, format: "wav" as const }]
        : []),
    ]),
    ...sounds.map(({ bytes }, index) => ({
      field: `ref_audio_${index + 1}`,
      bytes,
      format: "wav" as const,
    })),
  ];
  const body: Values = {
    model,
    prompt:
      !isLtx(model) && (start.length || end.length)
        ? h3AlignmentLine(String(values.prompt), frames, !!start.length, !!end.length)
        : values.prompt,
    seconds: seconds(frames),
    size: `${width}x${height}`,
    seed: Number(values.seed),
    ...(referenceParts ? { task: "ref2va" } : {}),
  };
  if (audioGuide) {
    const { bytes, frame } = audioGuide;
    checkGuideFrame(frame, frames);
    files.push({ field: "guide_audio", bytes, format: "wav" });
    if (frame !== undefined) body.guide_frame = frame;
  }
  const loras = radianceLoras(values.loras);
  if (loras.length) body.loras = loras;
  // FastH3 and distilled LTX-2.5 run only their trained schedules; tuning from another profile is left out.
  const fixed = fixedVideoSteps(model);
  const total = fixed || Number(values.steps);
  if (!fixed) body.num_inference_steps = total;
  // Only LTX-2.5's base model is guided; the others refuse a guidance scale and negative.
  if (isLtx(model) && !fixed) {
    body.guidance_scale = Number(values.cfg);
    body.negative_prompt = String(values.negative_prompt || "");
  }
  if (latentUpscale > 1) {
    body.latent_upscale = latentUpscale;
    if (refineSteps) {
      if (refineSteps >= total)
        throw new Error(`Upscale refine steps must be below the ${total}-step schedule.`);
      body.upscale_refine_steps = refineSteps;
    }
  }
  return { body: files.length ? form(body, files) : body };
}

/** Radiance's media API at one address. Errors keep Radiance's own words. */
// Radiance answers a generation only once its model has loaded (up to its 600 s load timeout) and
// the work has run, so Node fetch's 300 s header and body timeouts would drop finished work.
const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
const longFetch = ((url: string, init: object) =>
  undiciFetch(url, { ...init, dispatcher: patient })) as unknown as typeof fetch;
/** Covers a cold model load plus queueing and generation. */
export const radianceWorkMs = 30 * 60_000;

export class RadianceImageConnectionError extends Error {}

function imageTransportError(error: Error, phase: string): never {
  if (!(error instanceof TypeError) && error.name !== "TimeoutError") throw error;
  const cause = error.cause as { code?: unknown } | undefined;
  const code =
    typeof cause?.code === "string" && /^[A-Z][A-Z0-9_]{1,39}$/.test(cause.code)
      ? ` (${cause.code})`
      : "";
  const TransportError = error instanceof TypeError ? RadianceImageConnectionError : Error;
  throw new TransportError(`Radiance: image connection failed ${phase}${code}.`, { cause: error });
}

export class RadianceClient {
  private base: string;
  private fetchImpl: typeof fetch;
  private key?: string;

  /** `key`: the fleet's API key (STUDIO_RADIANCE_KEY), sent when set. */
  constructor(
    base: string,
    fetchImpl: typeof fetch = longFetch,
    key = process.env.STUDIO_RADIANCE_KEY,
  ) {
    this.base = base.replace(/\/$/, "");
    this.fetchImpl = fetchImpl;
    this.key = key;
  }

  private async call(
    method: string,
    route: string,
    body?: object | FormData,
    signal?: AbortSignal,
  ) {
    const multipart = body instanceof FormData;
    const response = await this.fetchImpl(this.base + route, {
      method,
      redirect: "error",
      signal: signal || AbortSignal.timeout(30_000),
      headers: {
        ...(body && !multipart ? { "content-type": "application/json" } : {}),
        ...(this.key ? { authorization: `Bearer ${this.key}` } : {}),
      },
      ...(body ? { body: multipart ? (body as unknown as BodyInit) : JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let detail = text;
      try {
        const answer = JSON.parse(text);
        detail = String(answer?.error?.message || answer?.error || text);
      } catch {
        // A plain-text refusal is the message itself.
      }
      throw Object.assign(
        new Error(
          `Radiance: ${detail.replace(/\s+/g, " ").trim().slice(0, 300) || `HTTP ${response.status}`}`,
        ),
        { status: response.status },
      );
    }
    return response;
  }

  async models(signal?: AbortSignal): Promise<RadianceModel[]> {
    const answer = await (await this.call("GET", "/v1/models", undefined, signal)).json();
    return (answer?.data || []).map((model: Values) => {
      const guide = model.capabilities?.video_guide_audio;
      return {
        id: String(model.id),
        state: String(model.state || ""),
        ...(Number.isSafeInteger(model.loads) ? { loads: model.loads } : {}),
        ...(Number.isSafeInteger(model.tp) ? { tp: model.tp } : {}),
        ...(typeof guide === "boolean" ? { capabilities: { video_guide_audio: guide } } : {}),
      };
    });
  }

  /** The fleet's recorded per-card busy fractions, aligned to Unix timestamps in seconds. */
  async cardHistory(since: number, signal?: AbortSignal) {
    const route = `/history?since=${since}`;
    const timeout = AbortSignal.timeout(2000);
    const { t, c } = (await (
      await this.call(
        "GET",
        route,
        undefined,
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      )
    ).json()) as { t: number[]; c: Record<string, (number | null)[]> };
    const first = t.findIndex((at) => at > since);
    if (first < 0) return;
    const cards = Object.entries(c).flatMap(([name, values]) => {
      const match = /^busy(\d+)$/.exec(name);
      return match && values.length === t.length
        ? [{ card: Number(match[1]), busy: values.slice(first) }]
        : [];
    });
    if (cards.length) return { at: t.slice(first), cards };
  }

  /**
   * Whether Radiance's live view shows every card under a fifth busy and no model running or waiting.
   * Returns false when that can't be checked within two seconds.
   */
  async idle() {
    try {
      const route = `/history?since=${Date.now() / 1000}`;
      const { live } = await (
        await this.call("GET", route, undefined, AbortSignal.timeout(2000))
      ).json();
      return (
        Boolean(live?.cards?.length) &&
        live.cards.every((card: Values) => card.busy < 0.2) &&
        !(live.models || []).some((model: Values) => model.in_flight || model.waiting)
      );
    } catch {
      return false;
    }
  }

  /**
   * Whether Radiance's live view runs or waits on no model but `models` (an adapter counts as its
   * base). Returns false when that can't be checked within two seconds.
   */
  async onlyBusyWith(models: string[]) {
    try {
      const route = `/history?since=${Date.now() / 1000}`;
      const { live } = await (
        await this.call("GET", route, undefined, AbortSignal.timeout(2000))
      ).json();
      return (
        Array.isArray(live?.models) &&
        live.models.every(
          (model: Values) =>
            !(model.in_flight || model.waiting) ||
            models.includes(String(model.parent || model.id)),
        )
      );
    } catch {
      return false;
    }
  }

  /** Every picture an image request made, as bytes. */
  async images(route: string, body: object | FormData, signal: AbortSignal) {
    const response = await this.call("POST", route, body, signal).catch((error) =>
      imageTransportError(error, "while waiting for a response"),
    );
    const answer = await response
      .json()
      .catch((error) => imageTransportError(error, "while reading the response"));
    const images = (answer?.data || []).map((item: Values) =>
      Buffer.from(String(item?.b64_json || ""), "base64"),
    );
    if (!images.length || images.some((bytes: Buffer) => !bytes.length))
      throw new Error("Radiance returned no generated images.");
    return images as Uint8Array[];
  }

  async createVideo(body: object | FormData, signal?: AbortSignal): Promise<RadianceVideo> {
    // The POST returns the video's id only after a cold model has loaded.
    const video = await (
      await this.call("POST", "/v1/videos", body, signal || AbortSignal.timeout(radianceWorkMs))
    ).json();
    if (!/^[\w-]+$/.test(String(video?.id || "")))
      throw new Error("Radiance returned an invalid video job identifier.");
    return video;
  }

  async video(id: string, signal?: AbortSignal): Promise<RadianceVideo> {
    return (await this.call("GET", `/v1/videos/${id}`, undefined, signal)).json();
  }

  async videoContent(id: string, signal?: AbortSignal) {
    const response = await this.call(
      "GET",
      `/v1/videos/${id}/content`,
      undefined,
      signal || AbortSignal.timeout(600_000),
    );
    if (Number(response.headers.get("content-length")) > maxVideoBytes)
      throw new Error("Radiance returned an unexpectedly large video.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length) throw new Error("Radiance returned no video content.");
    return bytes;
  }

  /** Frees a video job: after download, failure or cancellation. */
  async deleteVideo(id: string) {
    await this.call("DELETE", `/v1/videos/${id}`, undefined, AbortSignal.timeout(5000));
  }
}

/** Why a video job ended without its video, or "" while it runs or once it completed. */
export function videoFailure(video: RadianceVideo) {
  if (!["failed", "cancelled", "canceled", "expired"].includes(video.status)) return "";
  const detail = typeof video.error === "string" ? video.error : video.error?.message;
  return `Radiance: ${detail || `the video job ${video.status}.`}`;
}
