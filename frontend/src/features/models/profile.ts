// What the chosen model allows, read from its Radiance card: sizes, video lengths, reference slots.
import {
  DRAFT_THRESHOLD,
  IMAGE_ASPECTS,
  IMAGE_TIERS,
  STANDARD_PIXELS,
  VIDEO_ASPECTS,
  type QueueCapabilities,
} from "../../api/types.gen";
import { modelState } from "../../data/core";
import type { MediaModel } from "../../queries/models";

/** The composer output a job was made for: image, video or audio, cloud or not; nothing for upscales and the like. */
export const composerKind = (jobKind: string): "audio" | "image" | "video" | undefined => {
  const kind = jobKind.replace(/^cloud\./, "");
  return kind === "image" || kind === "video" || kind === "audio" ? kind : undefined;
};

/** A shared name gains the part of the ID that differs, such as "· fp8". */
export function modelLabel(p: MediaModel, all: MediaModel[]) {
  const twins = all.filter((o) => o.name === p.name);
  if (twins.length < 2) return p.name;
  const own = p.id.split("-"),
    others = twins.map((o) => o.id.split("-"));
  const shared = (at: (parts: string[]) => string | undefined) =>
    others.every((parts) => at(parts) === at(own));
  let start = 0;
  while (start < own.length - 1 && shared((parts) => parts[start])) start++;
  let end = own.length;
  while (end - 1 > start && shared((parts) => parts.at(end - own.length - 1))) end--;
  return `${p.name} · ${own.slice(start, end).join("-")}`;
}

/** Title-cases a quality tier such as "low" -> "Low". */
export const qualityLabel = (q: string) => q.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** A sampler's or scheduler's ID read as words, as they are known: dpmpp_2m_sde is DPM++ 2M SDE. */
export const samplerName = (id: string) =>
  id
    .split("_")
    .filter(Boolean)
    .map((w) =>
      w === "dpmpp"
        ? "DPM++"
        : /\d|^(sde|lcm|ddim|ddpm)$/.test(w)
          ? w.toUpperCase()
          : w[0]!.toUpperCase() + w.slice(1),
    )
    .join(" ");

const DOTS: Record<string, string> = {
  gray: "bg-muted",
  green: "bg-success",
  red: "bg-danger",
  yellow: "bg-warning",
};
/** Why a model that failed or went offline can't run. */
const BLOCKED: Record<string, string> = {
  Failed: "failed to load. Check Administration › Models.",
  Offline: "is offline.",
};
/** A Radiance state's name and dot, and why it blocks a run if it does. */
export const stateOf = (state: string) => {
  const [label, , color] = modelState(state);
  return { label, dot: DOTS[color] ?? "bg-muted", blocked: BLOCKED[label] };
};

/** The aspects offered for each kind, as the server lists them. */
export const ASPECTS = { image: IMAGE_ASPECTS, video: VIDEO_ASPECTS } as const;
/** Width over height of an aspect such as "3:2", 1 for one that doesn't parse. */
export const ratio = (aspect: string) => {
  const [w, h] = aspect.split(":").map(Number);
  return w! / h! || 1;
};

/** The aspects offered for a model: a cloud one's own list leaves out those it doesn't take. */
export const aspectsFor = (kind: keyof typeof ASPECTS, model?: { aspects?: string[] }) =>
  ASPECTS[kind].filter((a) => !model?.aspects || model.aspects.includes(a));

/** The listed aspect nearest a width and height. */
export const aspectOf = (w: number, h: number, listed: readonly string[] = ASPECTS.image) =>
  listed.reduce((a, b) =>
    Math.abs(Math.log((ratio(b) * h) / w)) < Math.abs(Math.log((ratio(a) * h) / w)) ? b : a,
  );

/** An image size's class by its square side, to the half thousand: 1K about 1 MP, 2K about 4 MP. */
const sizeClass = (pixels: number) => `${Math.round((Math.sqrt(pixels) / 1024) * 2) / 2}K`;
/**
 * Resolution tiers by pixel count, the second being the usual one where a card names no size. A
 * video's are their widescreen canvases, since sides round down and any fewer would miss them.
 */
export const TIERS = {
  image: IMAGE_TIERS.map((pixels) => ({ name: sizeClass(pixels), pixels })),
  video: [
    { name: "480p", pixels: 854 * 480 },
    { name: "720p", pixels: 1280 * 720 },
    { name: "1080p", pixels: 1920 * 1080 },
  ],
};

/**
 * A size as asked for: a picture's pixels, "1024 × 1024", but a clip's shape and resolution, as its
 * model makes the nearest size it can: "16:9 · 720p" for 1280x720.
 */
export function askedSize(kind: string, size: string) {
  if (kind !== "video") return size.replace("x", " × ");
  const [w = 0, h = 0] = size.split("x").map(Number);
  const tier = TIERS.video.find((t) => Math.abs((w * h) / t.pixels - 1) < 0.05);
  return `${aspectOf(w, h, ASPECTS.video)} · ${tier?.name ?? `${Math.min(w, h)}p`}`;
}

type Sizing = Pick<
  QueueCapabilities,
  "defaultSize" | "maxPixels" | "minPixels" | "sizeMultiple" | "speed"
>;

/** The size a model makes when a request names none, from its card. */
export function ownSize(caps?: Sizing) {
  const [w = 0, h = 0] = (caps?.defaultSize ?? "").split("x").map(Number);
  return w && h ? { w, h, pixels: w * h } : undefined;
}

/** The pixels a model makes unasked: its own size's, else the usual tier's. */
export const usualPixels = (kind: "image" | "video", caps?: Sizing) =>
  ownSize(caps)?.pixels ?? TIERS[kind][1]!.pixels;

/** The fewest pixels a model is run at: its minimum, held to its most. */
const floorOf = (caps?: Sizing) => Math.min(caps?.minPixels ?? 0, caps?.maxPixels || Infinity);

/** The pixels a draft takes on an image model: about 1K, less where its own size is smaller, more where it needs them. */
export function draftPixels(caps?: Sizing) {
  const about = Math.min(ownSize(caps)?.pixels ?? STANDARD_PIXELS, STANDARD_PIXELS);
  return Math.min(Math.max(about, floorOf(caps)), caps?.maxPixels || Infinity);
}

/** Whether a size is a draft's on a model. */
export const isDraftSize = (pixels: number, caps?: Sizing) =>
  pixels <= draftPixels(caps) * (DRAFT_THRESHOLD / STANDARD_PIXELS);

/** The size a draft is made at when none is set, as the server's (queue.Capabilities.Draft): the model's own where that is small enough, else its shape at a draft's pixels. */
export function draftSize(caps?: Sizing) {
  const own = ownSize(caps);
  if (own && own.pixels <= DRAFT_THRESHOLD && own.pixels >= (caps?.minPixels ?? 0)) return own;
  return dimensions(own ? aspectOf(own.w, own.h) : "1:1", draftPixels(caps), caps);
}

/**
 * The tiers a model offers within its card's limits: an image model's from its own size up, as
 * smaller ones render poorly, or from a draft's on a Fast one, and a video model's below its own
 * size, then its own named by its short side.
 */
export function tiers(kind: "image" | "video", caps?: Sizing) {
  const own = ownSize(caps);
  const fits = (pixels: number) => !caps?.maxPixels || pixels <= caps.maxPixels * 1.02;
  const list = TIERS[kind].filter(
    (t) => fits(t.pixels) && t.pixels >= (caps?.minPixels ?? 0) * 0.95,
  );
  if (!own) return list;
  if (kind === "image") {
    const least = caps?.speed === "fast" ? draftPixels(caps) : own.pixels;
    const from = list.filter((t) => t.pixels >= least * 0.95);
    // A draft held to a minimum between two tiers is the first one's size.
    const [first] = from;
    return first && caps?.speed === "fast" && least > STANDARD_PIXELS
      ? [{ ...first, pixels: least }, ...from.slice(1)]
      : from;
  }
  return [
    ...list.filter((t) => t.pixels < own.pixels * 0.95),
    { name: `${Math.min(own.w, own.h)}p`, pixels: own.pixels },
  ];
}

/** A size whose sides were rounded down, grown to the model's fewest pixels (queue.Capabilities.stepUp). */
function stepUp(width: number, height: number, r: number, caps?: Sizing) {
  const m = caps?.sizeMultiple || 16,
    max = caps?.maxPixels || Infinity;
  let w = width,
    h = height;
  while (w * h < floorOf(caps)) {
    if (r === 1 && w === h && (w + m) * (h + m) <= max) {
      w += m;
      h += m;
    } else if (w / h > r) h += m;
    else w += m;
    if (w * h > max) return { w: width, h: height };
  }
  return { w, h };
}

/**
 * Width and height in a ratio at about `pixels`, within the model's limits, each side on its multiple,
 * step for step as the server sizes a picture (queue.Capabilities.Fit); sizing_golden.json holds the
 * two together.
 */
function fit(r: number, pixels: number, caps?: Sizing) {
  const m = caps?.sizeMultiple || 16,
    area = Math.min(Math.max(pixels, floorOf(caps)), caps?.maxPixels || Infinity);
  // A side a hair under its multiple by floating point is on it.
  const side = (v: number) => Math.max(m, Math.floor(v / m + 1e-9) * m);
  return stepUp(side(Math.sqrt(area * r)), side(Math.sqrt(area / r)), r, caps);
}

/** A size with at least the model's fewest pixels, at the same shape (queue.Capabilities.lift). */
function lift(w: number, h: number, caps?: Sizing) {
  const m = caps?.sizeMultiple || 16,
    least = floorOf(caps),
    fw = Math.floor(w / m) * m,
    fh = Math.floor(h / m) * m;
  if (fw * fh >= least) return { w, h };
  // Short only by the rounding, it takes the step it lacks.
  if ((fw + m) * (fh + m) > least) return stepUp(Math.max(fw, m), Math.max(fh, m), w / h, caps);
  return fit(w / h, least, caps);
}

/** Width and height for an aspect at about `pixels`, as `fit` sizes them. */
export function dimensions(aspect: string, pixels: number, caps?: Sizing) {
  const d = fit(ratio(aspect), pixels, caps);
  return { ...d, label: `${d.w} × ${d.h}` };
}

/**
 * The size a draft takes to a model it moves to, "" for the model's own: a chosen one keeps its shape
 * at the model's usual pixels, a draft's on the Fast class or, with `drafting`, on a Fast model named.
 * That one starts at its own size, so a draft on it always names the draft's.
 */
export function sizeOn(p: MediaModel, size: string, drafting = false) {
  const [w = 0, h = 0] = size.split("x").map(Number);
  const fast = p.caps.kind === "image" && p.caps.speed === "fast" && !p.cloud,
    byClass = fast && p.id === "fast",
    drafts = byClass || (fast && drafting);
  if (!(w && h) && (byClass || !drafts)) return "";
  const own = byClass ? draftSize(p.caps) : ownSize(p.caps);
  const pixels = drafts
    ? draftPixels(p.caps)
    : usualPixels(p.caps.kind === "video" ? "video" : "image", p.caps);
  const d = w && h ? dimensions(aspectOf(w, h), pixels, p.caps) : draftSize(p.caps);
  return own && d.w === own.w && d.h === own.h ? "" : `${d.w}x${d.h}`;
}

/** Snaps a typed size onto the model's multiple, scaled to within its minimum and maximum keeping the shape (queue.Capabilities.fitted). */
export function customSize(w: number, h: number, caps: Sizing) {
  const m = caps.sizeMultiple || 16,
    sw = Math.round(w / m) * m,
    sh = Math.round(h / m) * m;
  if (!sw || !sh) return null;
  const over = !!caps.maxPixels && sw * sh > caps.maxPixels;
  const d = over ? fit(sw / sh, caps.maxPixels!, caps) : lift(sw, sh, caps);
  return `${d.w}x${d.h}`;
}

/** A draft's size as its model runs it: one under the model's minimum, as an older run or a recipe may bring, is lifted to it (queue.Capabilities.lifted). */
export function leastSize(size: string, caps?: Sizing) {
  const [w = 0, h = 0] = size.split("x").map(Number);
  if (!(w > 0 && h > 0)) return size;
  const d = lift(w, h, caps);
  return `${d.w}x${d.h}`;
}

/** The longer lengths offered above the longest a model makes in one go, where Studio makes it in parts. */
const LONG_LENGTHS = [15, 20, 30, 45, 60, 90, 120];

/**
 * The video lengths a model's card allows, in whole seconds, its default, and the longest it makes in
 * one go: any longer is made in parts, each continuing the last.
 */
export function lengths(caps: QueueCapabilities) {
  const l = caps.length;
  if (!l) return { choices: [], fallback: 0, whole: 0 };
  const choices: number[] = [];
  for (let s = Math.ceil((l.minFrames - 1) / l.fps); s * l.fps + 1 <= l.maxFrames; s++)
    choices.push(s);
  const singleMax = choices.at(-1) ?? Math.floor((l.maxFrames - 1) / l.fps);
  if (l.maxLongFrames && l.maxLongFrames > l.maxFrames) {
    const maxLong = Math.floor((l.maxLongFrames - 1) / l.fps);
    const extra = LONG_LENGTHS.filter((s) => s > singleMax && s <= maxLong);
    choices.push(...(extra.length ? extra : maxLong > singleMax ? [maxLong] : []));
  }
  return {
    choices,
    whole: singleMax,
    fallback: Math.round((l.minFrames + (l.maxFrames - l.minFrames) / 3) / l.fps),
  };
}

export type VideoMode = "frames" | "references";

/** A video model that takes start frames and reference media, but not together, offers one or the other. */
export const takesBoth = (caps: QueueCapabilities) =>
  caps.kind === "video" &&
  !caps.keyframesWithRefs &&
  !!caps.startFrame &&
  !!(caps.videoReferences || caps.videoClips || caps.videoSounds);

/** Whether a video draft fills reference media rather than frames. */
const referenceMode = (caps: QueueCapabilities, mode: VideoMode) =>
  !(caps.startFrame || caps.endFrame) || (takesBoth(caps) && mode === "references");

const numbered = (n = 0, label: string) =>
  Array.from({ length: n }, (_, i) => (n > 1 ? `${label} ${i + 1}` : label));

/** Primary reference slots: an edit's source image, numbered image references, or a video's start/end frames. */
export function slots(caps: QueueCapabilities, mode: VideoMode = "frames"): string[] {
  if (caps.kind !== "video")
    return Array.from({ length: caps.references ?? 0 }, (_, i) =>
      i === 0 && caps.edit ? "Image to Edit" : `Reference ${i + 1}`,
    );
  if (!caps.keyframesWithRefs && referenceMode(caps, mode)) return [];
  return [caps.startFrame && "Start Frame", caps.endFrame && "End Frame"].filter(
    (s): s is string => !!s,
  );
}

/** A video model's slots for reference pictures, clips and sounds, and for a song from audio, and an audio model's for the voices it clones. */
export function clipSlots(caps: QueueCapabilities, mode: VideoMode = "frames") {
  const on = caps.kind === "video" && (!!caps.keyframesWithRefs || referenceMode(caps, mode));
  return {
    pictures: on ? numbered(caps.videoReferences, "Reference") : [],
    clips: on ? numbered(caps.videoClips, "Clip") : [],
    sounds: on ? numbered(caps.videoSounds, "Sound") : [],
    song: caps.kind === "video" && caps.song ? ["Song"] : [],
    voices: caps.kind === "audio" ? numbered(caps.audioReferences, "Voice") : [],
  };
}

/** The draft's video reference pictures, clips, sounds and song as Studio's request names them, in slot order. */
export const clipReferences = (
  d: {
    pictures: number[];
    clips: number[];
    muted: number[];
    sounds: number[];
    song: number[];
    videoMode: VideoMode;
  },
  caps: QueueCapabilities,
) => {
  const { pictures, clips, sounds, song } = clipSlots(caps, d.videoMode);
  return [
    ...d.pictures.slice(0, pictures.length).map((id) => ({ id, role: "reference" })),
    ...d.clips.slice(0, clips.length).map((id) => ({
      id,
      role: "video",
      muted: d.muted.includes(id) || undefined,
    })),
    ...d.sounds.slice(0, sounds.length).map((id) => ({ id, role: "audio" })),
    ...d.song.slice(0, song.length).map((id) => ({ id, role: "song" })),
  ];
};

/** The draft's voices an audio model clones, each with what it says. */
export const voiceReferences = (
  d: { voices: number[]; transcripts: Record<string, string> },
  caps: QueueCapabilities,
) =>
  d.voices.slice(0, clipSlots(caps).voices.length).map((id) => ({
    id,
    role: "reference",
    text: d.transcripts[id]?.trim() ?? "",
  }));

/** The draft's pictures the model takes: an image's references, or a video's frames and reference pictures. */
export const sentPictures = (
  d: { references: number[]; pictures: number[]; videoMode: VideoMode },
  caps: QueueCapabilities,
) =>
  [
    ...d.references.slice(0, slots(caps, d.videoMode).length),
    ...d.pictures.slice(0, clipSlots(caps, d.videoMode).pictures.length),
  ].filter(Boolean);

/** The role Studio's request names for a slot. */
export const roleOf = (slot: string) =>
  slot.startsWith("Start") ? "start" : slot.startsWith("End") ? "end" : "reference";

/** A rebalance value as a model's card lists it: Off, On or a preset's name. */
export const rebalanceLabel = (v: unknown) =>
  v === true ? "On" : v === false ? "Off" : String(v).charAt(0).toUpperCase() + String(v).slice(1);

/** "2K" for "2k"; video resolutions read as written. */
export const resolutionLabel = (r: string) => r.replace(/k$/, "K");

/** A cloud model's resolutions for the draft: a video that ends on a picture makes at most 720p. */
export function resolutions(
  p: MediaModel,
  d: { references: number[]; videoMode: VideoMode },
): string[] {
  const ends = slots(p.caps, d.videoMode).some(
    (slot, i) => roleOf(slot) === "end" && !!d.references[i],
  );
  return (p.resolutions ?? []).filter((r) => !ends || r !== "1080p");
}
