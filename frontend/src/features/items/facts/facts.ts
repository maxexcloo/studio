import { mediaLabel, shown } from "../../../api/media";
import type { StoreMedia } from "../../../api/types.gen";
import { named } from "../../../data/models/models";
import {
  bytes,
  dateTime,
  duration,
  elapsed,
  stepsLabel,
  strengthFirst,
} from "../../../lib/values/format";
import type { Model } from "../../../queries/models/models";
import { qualityLabel, resolutionLabel, samplerName } from "../../models/profile";
import { originName } from "./origins";

type Row = [string, string | undefined];

const QUANT_SUFFIX =
  /\s+(?:\([^)]*\d[^)]*\)|(?:\d+STEP\s+)?(?:BF16|FP16|FP8|FP4|I8G?|IQ\d+[A-Z]*|Q\d+[A-Z0-9_]*))$/i;
/** A model's name without the quantisation it was served at, which only admins see. */
export const plainModelName = (name: string) => name.replace(QUANT_SUFFIX, "");
/** The Library names (with strength) of any LoRAs `media` used, skipping unnamed raw IDs. */
export const mediaLoraNames = (
  media?: StoreMedia,
  loraTitle?: (id: string) => string | undefined,
) =>
  (media?.settings?.loras ?? [])
    .map((l) => {
      const name = named(l.name, loraTitle?.(l.name), media?.loraNames?.[l.name]);
      return name ? strengthFirst(name, l.strength) : "";
    })
    .filter(Boolean);
/** Those of `mediaLoraNames` a comparison's side doesn't already name. */
export const lorasBeside = (side: string | undefined, loras: string[]) =>
  side ? loras.filter((lora) => !side.includes(lora.replace(/^-?[\d.]+ /, ""))) : loras;
/**
 * The viewer header's words beside the item's model: `title` heads it, unset where the model does
 * instead (an untitled picture or video), and `meta` is its origin, non-default steps, size and length.
 */
export function headingParts(m: StoreMedia, model: { id?: string; name?: string; listed?: Model }) {
  const caps = model.listed?.capabilities;
  const steps = m.settings.steps;
  return {
    title: m.title || m.kind === "audio" || !model.id ? mediaLabel(m) : undefined,
    meta: [
      m.origin === "composer" ? "" : originName(m.origin),
      steps && steps !== (caps?.defaultSteps ?? caps?.fixedSteps)
        ? stepsLabel(steps, model.name ?? model.id ?? "")
        : "",
      // Audio's size is its picture's, which says nothing about it.
      m.kind !== "audio" && m.width && m.height ? `${m.width} × ${m.height}` : "",
      m.duration ? duration(m.duration) : "",
    ]
      .filter(Boolean)
      .join(" · "),
  };
}
/** A stretch of time, left out when nothing was measured. */
const took = (ms: number) => (ms > 0 ? elapsed(ms) : undefined);

/** Generation settings, where the item has them; a single result goes without saying. Music's instructions are its style, as the composer names them. */
export function settingRows(m: StoreMedia, music = false): Row[] {
  const p = m.settings;
  const audio = m.kind === "audio";
  return [
    ["Length", audio && p.seconds ? `${p.seconds} s` : undefined],
    [music ? "Style" : "Instructions", p.instructions],
    ["Voice", p.voice],
    ["Guidance", p.guidance?.toString()],
    ["Count", p.count && p.count > 1 ? String(p.count) : undefined],
    ["Steps", p.steps?.toString()],
    ["Quality", p.quality && qualityLabel(p.quality)],
    ["Resolution", p.resolution && resolutionLabel(p.resolution)],
    ["Sampler", p.sampler && samplerName(p.sampler)],
    ["Scheduler", p.scheduler && samplerName(p.scheduler)],
    ["Seed", p.seed?.toString()],
  ];
}

/**
 * The file shown, at the size of the upscale in the item's place when one is; `original` is what
 * an upscale was made from, `upscale` names the upscale shown and `strength` is what it ran at.
 */
export function outputRows(
  m: StoreMedia,
  original?: StoreMedia,
  upscale?: string,
  strength?: number,
): Row[] {
  const size = shown(m);
  const from = original ?? (size.id === m.id ? undefined : m);
  const video = m.kind === "video" && m.frameRate ? m.frameRate : undefined;
  return [
    // Audio is as large as its picture, which says nothing about it.
    ["Dimensions", m.kind === "audio" ? undefined : `${size.width} × ${size.height}`],
    ["Original Size", from && `${from.width} × ${from.height}`],
    ["Upscale", upscale],
    ["Upscale Strength", strength?.toString()],
    ["Length", m.kind !== "image" && m.duration ? duration(m.duration) : undefined],
    ["Frame Rate", video ? `${Math.round(video * 100) / 100} fps` : undefined],
    ["Frames", video && m.duration ? String(Math.round(m.duration * video)) : undefined],
    ["File Name", m.fileName],
    ["File Size", m.fileSize ? bytes(m.fileSize) : undefined],
    // The format by name: PNG, not image/png.
    ["Type", m.mime?.split("/")[1]?.replace(/^x-/, "").toUpperCase()],
    ["Made", dateTime(m.createdAt)],
  ];
}

export function timingRows({ timing: t }: StoreMedia): Row[] {
  if (!t) return [];
  return [
    ["Waited", t.startedAt ? took(t.startedAt - t.queuedAt) : undefined],
    ["Active", t.startedAt ? took(t.finishedAt - t.startedAt) : undefined],
    ["Total", took(t.finishedAt - t.queuedAt)],
  ];
}

const ROLES: Record<string, string> = {
  audio: "Sound",
  end: "End Frame",
  song: "Song",
  start: "Start Frame",
  video: "Clip",
};

/** An item's references by how each was applied, with a video's frames, clips and sounds and audio's voices named. */
export function referencesOf(m: StoreMedia) {
  const groups = new Map<string, number[]>();
  for (const { id, role } of m.settings.references ?? []) {
    const name = m.kind === "audio" ? "Voice" : (ROLES[role] ?? "Reference");
    groups.set(name, [...(groups.get(name) ?? []), id]);
  }
  return [...groups].map(([role, ids]) => ({ role, ids }));
}
