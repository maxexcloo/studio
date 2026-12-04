// Synthetic results: what a run of a given kind and size returns, near its source's colours.
import { catalogue, type MediaItem } from "@/media/catalogue";

export type Aspect = "landscape" | "portrait" | "square" | "wide";
export type Settings = { aspect: Aspect; count: number; kind: "image" | "video"; model: string };
export type Action = "animate" | "create" | "edit" | "extend" | "remix" | "vary";
export type Job = {
  error?: string;
  id: string;
  item: MediaItem;
  liked?: boolean;
  progress: number;
  retried?: boolean;
  runId: string;
  status: "done" | "failed" | "running" | "waiting";
  upscale?: boolean;
};
export type Run = {
  action: Action;
  draft?: boolean;
  id: string;
  jobs: string[];
  /** The job this run iterates on. */
  parent?: string;
  prompt: string;
  refs: MediaItem[];
  settings: Settings;
  type: "run";
};
export type Message = {
  id: string;
  /** The model is still answering; its text is placed but not yet shown. */
  pending?: boolean;
  role: "model" | "user";
  text: string;
  type: "message";
};
export type Entry = Message | Run;

export const ASPECTS: Record<Aspect, (ratio: number) => boolean> = {
  landscape: (ratio) => Math.abs(ratio - 3 / 2) < 0.01,
  portrait: (ratio) => Math.abs(ratio - 2 / 3) < 0.01,
  square: (ratio) => ratio === 1,
  wide: (ratio) => Math.abs(ratio - 16 / 9) < 0.01,
};
export const DEFAULTS: Settings = {
  aspect: "portrait",
  count: 4,
  kind: "image",
  model: "Flux Dev",
};

export const hash = (text: string) =>
  [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);

/** Distinct results for a run: matching kind and aspect, near the source's colours if any. */
export function pick(settings: Settings, seed: string, count: number, near?: MediaItem) {
  const kind = catalogue.filter((item) => item.kind === settings.kind);
  const sized = kind.filter((item) => ASPECTS[settings.aspect](item.width / item.height));
  let pool = settings.kind === "image" && sized.length > 0 ? sized : kind;
  if (near) {
    const distance = (item: MediaItem) => {
      const delta = Math.abs(item.hues[0] - near.hues[0]) % 360;
      return Math.min(delta, 360 - delta);
    };
    pool = pool.filter((item) => item.id !== near.id).toSorted((a, b) => distance(a) - distance(b));
    pool = pool.slice(0, Math.max(count + 2, 6));
  }
  const start = hash(seed);
  return Array.from({ length: count }, (_, index) => pool[(start + index) % pool.length]!);
}
