// What the chosen model allows, read from its Radiance card: sizes, video lengths, reference slots.
import type { QueueCapabilities } from "studio-web/types";

import { CLOUD_NAMES, readable, type Model } from "../../queries/models";

export type Profile = {
  id: string;
  name: string;
  state: string;
  cloud: boolean;
  family: string;
  caps: QueueCapabilities;
  qualities?: string[];
};

/** Every model the composer can pick for an output: Radiance's, then the cloud's. */
export function profiles(
  models: Model[],
  cloud: { id: string; kind: string; qualities?: string[] }[],
  kind: string,
): Profile[] {
  return [
    ...models
      .filter((m) => m.capabilities.kind === kind)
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
        name: CLOUD_NAMES[m.id] ?? readable(m.id),
        state: "resident",
        cloud: true,
        family: "Cloud",
        caps: { kind: m.kind },
        qualities: m.qualities,
      })),
  ];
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
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Radiance's model states: resident runs at once, cold loads on first use; failed and parked can't run. */
export const STATES: Record<string, { label: string; dot: string; blocked?: string }> = {
  closing: { label: "Unloading", dot: "bg-muted" },
  cold: { label: "Loads on Use", dot: "bg-muted" },
  failed: {
    label: "Failed",
    dot: "bg-danger",
    blocked: "failed to load. Check Settings › Models.",
  },
  loading: { label: "Loading", dot: "bg-warning" },
  parked: {
    label: "Stopped",
    dot: "bg-muted",
    blocked: "is stopped. Start it in Settings › Models.",
  },
  resident: { label: "Ready", dot: "bg-success" },
};
export const stateOf = (state: string) =>
  STATES[state] ?? { label: "Offline", dot: "bg-danger", blocked: "is offline." };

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

/** Snaps a typed size onto the model's multiple; null when it is over the model's maximum. */
export function customSize(w: number, h: number, caps: QueueCapabilities) {
  const m = caps.sizeMultiple ?? 16,
    sw = Math.round(w / m) * m,
    sh = Math.round(h / m) * m;
  if (!sw || !sh || (caps.maxPixels && sw * sh > caps.maxPixels)) return null;
  return `${sw}x${sh}`;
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

/** A video model that takes start frames and reference pictures offers one or the other. */
export const takesBoth = (caps: QueueCapabilities) =>
  caps.kind === "video" && !!caps.startFrame && !!caps.videoReferences;

/** Reference slots by role: an edit's source image, numbered references, or a video's frames or reference pictures. */
export function slots(caps: QueueCapabilities, mode: VideoMode = "frames"): string[] {
  if (caps.kind !== "video")
    return Array.from({ length: caps.references ?? 0 }, (_, i) =>
      i === 0 && caps.edit ? "Image to Edit" : `Reference ${i + 1}`,
    );
  const frames = [caps.startFrame && "Start Frame", caps.endFrame && "End Frame"].filter(
    (s): s is string => !!s,
  );
  const n = caps.videoReferences ?? 0;
  const pictures = Array.from({ length: n }, (_, i) =>
    n > 1 ? `Video Reference ${i + 1}` : "Video Reference",
  );
  return !frames.length || (takesBoth(caps) && mode === "references") ? pictures : frames;
}

/** The role Studio's request names for a slot. */
export const roleOf = (slot: string) =>
  slot.startsWith("Start") ? "start" : slot.startsWith("End") ? "end" : "reference";
