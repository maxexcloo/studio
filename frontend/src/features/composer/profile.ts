// What the chosen model allows, read from its Radiance card: sizes, video lengths, reference slots.
import type { CloudGenerationModel, QueueCapabilities } from "../../api/types.gen";
import { modelState } from "../../data/core";
import { makes, type Model } from "../../queries/models";

export type Profile = {
  id: string;
  name: string;
  state: string;
  cloud: boolean;
  family: string;
  caps: QueueCapabilities;
  qualities?: string[];
  resolutions?: string[];
};

/** Every model the composer can pick for an output: Radiance's, then the cloud's. */
export function profiles(
  models: Model[],
  cloud: CloudGenerationModel[],
  kind: "image" | "video",
): Profile[] {
  return [
    ...models
      .filter((m) => makes(m, kind))
      .map((m) => ({
        id: m.id,
        name: m.name,
        state: m.state,
        cloud: false,
        family: m.familyName ?? "Other",
        caps: m.capabilities,
      })),
    ...cloud
      .filter((m) => m.kind === kind)
      .map((m) => ({
        id: m.id,
        name: m.name,
        state: "resident",
        cloud: true,
        family: "Cloud",
        caps: m.capabilities,
        qualities: m.qualities,
        resolutions: m.resolutions,
      })),
  ];
}

/** A shared name gains the part of the ID that differs, such as "· fp8". */
export function modelLabel(p: Profile, all: Profile[]) {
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

/** "Edit · 4 References · LoRAs": what a model can do, for the picker. */
export function abilities(p: Profile) {
  const c = p.caps;
  return [
    c.edit && "Edit",
    c.inpaint && "Mask",
    c.references && `${c.references} Reference${c.references > 1 ? "s" : ""}`,
    c.loras && "LoRAs",
    c.startFrame && (c.endFrame ? "Start & End Frames" : "Start Frame"),
    c.videoReferences && "Video Reference",
    c.audio && "Sound",
    c.transparent && "Transparent",
    c.fixedSteps && `${c.fixedSteps} Steps`,
    p.qualities?.join(" · "),
    p.resolutions?.map(resolutionLabel).join(" · "),
  ]
    .filter(Boolean)
    .join(" · ");
}

const DOTS: Record<string, string> = {
  gray: "bg-muted",
  green: "bg-success",
  red: "bg-danger",
  yellow: "bg-warning",
};
/** Why a model that failed, stopped or went offline can't run. */
const BLOCKED: Record<string, string> = {
  Failed: "failed to load. Check Settings › Models.",
  Offline: "is offline.",
  Stopped: "is stopped. Start it in Settings › Models.",
};
/** A Radiance state's name and dot as the data layer names it, and why it blocks a run if it does. */
export const stateOf = (state: string) => {
  const [label, , color] = modelState(state);
  return { label, dot: DOTS[color] ?? "bg-muted", blocked: BLOCKED[label] };
};

export const ASPECTS = {
  image: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "9:16", "16:9"],
  video: ["16:9", "9:16", "1:1", "4:3", "3:4"],
} as const;
const ratio = (aspect: string) => {
  const [w, h] = aspect.split(":").map(Number);
  return w / h;
};

/** Resolution tiers by pixel count, the second being the usual one; tiers over the model's maximum are offered but disabled. */
const TIERS = {
  image: [
    { name: "Draft", pixels: 0.5e6 },
    { name: "Standard", pixels: 1.05e6 },
    { name: "Large", pixels: 2.1e6 },
    { name: "Extra Large", pixels: 4.2e6 },
  ],
  video: [
    { name: "480p", pixels: 0.41e6 },
    { name: "720p", pixels: 0.92e6 },
    { name: "1080p", pixels: 2.07e6 },
  ],
};
export const tiers = (kind: "image" | "video") => TIERS[kind];

/** Width and height for an aspect at about `pixels`, on the model's size multiple. */
export function dimensions(aspect: string, pixels: number, multiple = 16) {
  const r = ratio(aspect),
    round = (v: number) => Math.max(multiple, Math.round(v / multiple) * multiple);
  const h = round(Math.sqrt(pixels / r)),
    w = round(h * r);
  return { w, h, label: `${w} × ${h}` };
}

/** Snaps a typed size onto the model's multiple, scaled down to its maximum keeping the shape. */
export function customSize(w: number, h: number, caps: QueueCapabilities) {
  const m = caps.sizeMultiple ?? 16,
    sw = Math.round(w / m) * m,
    sh = Math.round(h / m) * m;
  if (!sw || !sh) return null;
  if (!caps.maxPixels || sw * sh <= caps.maxPixels) return `${sw}x${sh}`;
  const scale = Math.sqrt(caps.maxPixels / (w * h)),
    side = (v: number) => Math.max(m, Math.floor((v * scale) / m) * m);
  return `${side(w)}x${side(h)}`;
}

/** The video lengths a model's card allows, in whole seconds, and its default. */
export function lengths(caps: QueueCapabilities) {
  const l = caps.length;
  if (!l) return { choices: [], fallback: 0 };
  const choices: number[] = [];
  for (let s = Math.ceil((l.minFrames - 1) / l.fps); s * l.fps + 1 <= l.maxFrames; s++)
    choices.push(s);
  return { choices, fallback: Math.round((l.minFrames + (l.maxFrames - l.minFrames) / 3) / l.fps) };
}

export type VideoMode = "frames" | "references";

/** A video model that takes start frames and reference media offers one or the other. */
export const takesBoth = (caps: QueueCapabilities) =>
  caps.kind === "video" &&
  !!caps.startFrame &&
  !!(caps.videoReferences || caps.videoClips || caps.videoSounds);

/** Whether a video draft fills reference media rather than frames. */
const referenceMode = (caps: QueueCapabilities, mode: VideoMode) =>
  !(caps.startFrame || caps.endFrame) || (takesBoth(caps) && mode === "references");

const numbered = (n = 0, label: string) =>
  Array.from({ length: n }, (_, i) => (n > 1 ? `${label} ${i + 1}` : label));

/** Reference slots by role: an edit's source image, numbered references, or a video's frames or reference pictures. */
export function slots(caps: QueueCapabilities, mode: VideoMode = "frames"): string[] {
  if (caps.kind !== "video")
    return Array.from({ length: caps.references ?? 0 }, (_, i) =>
      i === 0 && caps.edit ? "Image to Edit" : `Reference ${i + 1}`,
    );
  const frames = [caps.startFrame && "Start Frame", caps.endFrame && "End Frame"].filter(
    (s): s is string => !!s,
  );
  return referenceMode(caps, mode) ? numbered(caps.videoReferences, "Video Reference") : frames;
}

/** A video model's slots for reference clips and sounds, taken from gallery videos. */
export function clipSlots(caps: QueueCapabilities, mode: VideoMode = "frames") {
  const on = caps.kind === "video" && referenceMode(caps, mode);
  return {
    clips: on ? numbered(caps.videoClips, "Clip") : [],
    sounds: on ? numbered(caps.videoSounds, "Sound") : [],
  };
}

/** The draft's clips and sounds as Studio's request names them, in slot order. */
export const clipReferences = (
  d: { clips: number[]; sounds: number[]; videoMode: VideoMode },
  caps: QueueCapabilities,
) => {
  const { clips, sounds } = clipSlots(caps, d.videoMode);
  return [
    ...d.clips.slice(0, clips.length).map((id) => ({ id, role: "video" })),
    ...d.sounds.slice(0, sounds.length).map((id) => ({ id, role: "audio" })),
  ];
};

/** The role Studio's request names for a slot. */
export const roleOf = (slot: string) =>
  slot.startsWith("Start") ? "start" : slot.startsWith("End") ? "end" : "reference";

/** "2K" for "2k"; video resolutions read as written. */
export const resolutionLabel = (r: string) => r.replace(/k$/, "K");

/** A cloud model's resolutions for the draft: a video that ends on a picture makes at most 720p. */
export function resolutions(
  p: Profile,
  d: { references: number[]; videoMode: VideoMode },
): string[] {
  const ends = slots(p.caps, d.videoMode).some(
    (slot, i) => roleOf(slot) === "end" && d.references[i] !== undefined,
  );
  return (p.resolutions ?? []).filter((r) => !ends || r !== "1080p");
}
