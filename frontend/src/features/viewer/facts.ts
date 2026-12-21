import type { StoreMedia } from "../../api/types.gen";
import { bytes, dateTime, duration } from "../../lib/format";

type Row = [string, string | undefined];

const QUANT_SUFFIX =
  /\s+(?:\([^)]*\d[^)]*\)|(?:\d+STEP\s+)?(?:BF16|FP16|FP8|FP4|I8G?|IQ\d+[A-Z]*|Q\d+[A-Z0-9_]*))$/i;
/** A model's name without the quantisation it was served at, which only admins see. */
export const plainModelName = (name: string) => name.replace(QUANT_SUFFIX, "");
const elapsed = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Generation settings, where the item has them; a single result goes without saying. Music's instructions are its style, as the composer names them. */
export function settingRows(m: StoreMedia, music = false): Row[] {
  const p = m.settings;
  const audio = m.kind === "audio";
  return [
    ["Duration", audio && p.seconds ? `${p.seconds} s` : undefined],
    [music ? "Style" : "Instructions", p.instructions],
    ["Voice", p.voice],
    ["Guidance", p.guidance?.toString()],
    ["Count", p.count && p.count > 1 ? String(p.count) : undefined],
    ["Steps", p.steps?.toString()],
    ["Quality", p.quality],
    ["Resolution", p.resolution],
    ["Sampler", p.sampler],
    ["Scheduler", p.scheduler],
    ["Seed", p.seed?.toString()],
  ];
}

/** The file shown; `original` is what an upscale was made from. */
export const outputRows = (m: StoreMedia, original?: StoreMedia): Row[] => [
  // Audio is as large as its picture, which says nothing about it.
  ["Dimensions", m.kind === "audio" ? undefined : `${m.width} × ${m.height}`],
  ["Original Size", original && `${original.width} × ${original.height}`],
  ["Length", m.kind !== "image" && m.duration ? duration(m.duration) : undefined],
  ["File Size", m.fileSize ? bytes(m.fileSize) : undefined],
  ["Type", m.mime],
  ["Made", dateTime(m.createdAt)],
];

export function timingRows({ timing: t }: StoreMedia): Row[] {
  if (!t) return [];
  return [
    ["Queue", t.startedAt ? elapsed(t.startedAt - t.queuedAt) : undefined],
    ["Active", t.startedAt ? elapsed(t.finishedAt - t.startedAt) : undefined],
    ["Total", elapsed(t.finishedAt - t.queuedAt)],
  ];
}

const ROLES: Record<string, string> = {
  audio: "Sound",
  end: "End Frame",
  song: "Song",
  start: "Start Frame",
  video: "Clip",
};

/** An item's references with a video's frames, clips and sounds named. */
export function referencesOf(m: StoreMedia) {
  return (m.settings.references ?? []).map(({ id, role }) => ({
    id,
    role: ROLES[role] ?? "Reference",
  }));
}
