import { createSignal } from "solid-js";
import type { JSONValue, StoreJob, StudioRequest } from "studio-web/types";

import { paramsOf, type Media } from "../../api/media";
import { useSubmit } from "../../queries/jobs";

/** Failures already show through the mutation cache's toast. */
export const noop = () => {};
/** Drops undefined fields, as the JSON request body would. */
export const json = (v: object) => JSON.parse(JSON.stringify(v)) as JSONValue;

// The menus' own choices, kept for the session like studio-web's last-used picks.
export const [length, setLength] = createSignal(5);
export const [videoModel, setVideoModel] = createSignal("wan22");
export const [editModel, setEditModel] = createSignal("qwen-image-edit");
const [engine, setEngine] = createSignal("seedvr2");
export { engine, setEngine };

export type Options = { onJob?: (job: StoreJob) => void; frameAt?: () => number };

/** The generation requests an item's actions make. */
export function useItemJobs(options: Options) {
  const submit = useSubmit();
  const run = (job: StudioRequest<"POST /api/jobs">) =>
    submit.mutate(job).then((j) => options.onJob?.(j), noop);
  const base = (m: Media) => {
    const p = paramsOf(m);
    return {
      prompt: m.prompt,
      aspectRatio: p.aspectRatio,
      steps: p.steps,
      guidance: p.guidance,
      negativePrompt: p.negativePrompt,
      loras: p.loras,
    };
  };
  const again = (m: Media, extra: Record<string, unknown> = {}) =>
    run({
      kind: m.kind,
      model: m.model,
      parentId: m.id,
      action: "recreate",
      request: json({ ...base(m), count: 1, ...extra }),
    });
  const edit = (m: Media, prompt: string) =>
    run({
      kind: "image",
      model: editModel(),
      parentId: m.id,
      action: "edit",
      request: { prompt, references: [m.id], count: 1 },
    });
  const motion = (m: Media, prompt: string) =>
    run({
      kind: "video",
      model: videoModel(),
      parentId: m.id,
      action: "animate",
      request: {
        prompt: `${prompt.toLowerCase()}, ${m.prompt}`,
        references: [m.id],
        seconds: length(),
        aspectRatio: paramsOf(m).aspectRatio ?? "",
      },
    });
  const upscale = (m: Media, scale: number) =>
    run({
      kind: m.kind,
      model: engine(),
      parentId: m.id,
      action: "upscale",
      request: { scale, references: [m.id] },
    });
  return { again, base, edit, motion, upscale };
}
