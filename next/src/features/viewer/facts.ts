import type { StoreMedia } from "studio-web/types";

import { paramsOf } from "../../api/media";
import { bytes, dateTime, duration } from "../../lib/format";

type Row = [string, string | undefined];
const elapsed = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Generation settings, where the item has them; a single result goes without saying. */
export function settingRows(m: StoreMedia): Row[] {
  const p = paramsOf(m);
  return [
    ["Guidance", p.guidance?.toString()],
    ["Count", p.n && p.n > 1 ? String(p.n) : undefined],
    ["Steps", p.steps?.toString()],
    ["Quality", p.quality],
    ["Resolution", p.resolution],
    ["Sampler", p.sampler],
    ["Scheduler", p.scheduler],
    ["Seed", p.seed?.toString()],
    ["Size", p.size?.replace("x", "×")],
  ];
}

/** The file shown; `original` is what an upscale was made from. */
export const outputRows = (m: StoreMedia, original?: StoreMedia): Row[] => [
  ["Dimensions", `${m.width} × ${m.height}`],
  ["Original Size", original && `${original.width} × ${original.height}`],
  ["Length", m.duration ? duration(m.duration) : undefined],
  ["File", m.fileName],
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

/** An item's references with a video's start and end frames named. */
export function referencesOf(m: StoreMedia) {
  const p = paramsOf(m);
  return (p.referenceIds ?? []).flatMap((r, i) => {
    const id = typeof r === "number" ? r : r.id,
      role = typeof r === "number" ? p.referenceRoles?.[i] : r.role;
    return typeof id === "number"
      ? [
          {
            id,
            role: role === "start" ? "Start Frame" : role === "end" ? "End Frame" : "Reference",
          },
        ]
      : [];
  });
}
