import type {
  JSONValue,
  StoreJob,
  StoreJobInputInput,
  StoreMedia,
  StudioRequest,
} from "../../api/types.gen";
import { persisted } from "../../lib/persisted";
import { useUpscalers } from "../../queries/edits";
import { useSubmit } from "../../queries/jobs";
import { useCloudModels, useModels, type Model } from "../../queries/models";
import { useWorkDefaults } from "../../queries/settings";

/** Failures already show through the mutation cache's toast. */
export const noop = () => {};
/** Drops undefined fields, as the JSON request body would. */
export const json = (v: object) => JSON.parse(JSON.stringify(v)) as JSONValue;
const plain = (v: StoreJobInputInput) => json(v) as StoreJobInputInput;

// The menus' own picks, remembered per account; until one is made the choice follows Settings › Work Defaults.
const [picked, pick] = persisted<{
  length?: number;
  video?: string;
  edit?: string;
  engine?: string;
}>("item-menus", {});
export const setLength = (length: number) => pick({ length });
export const setVideoModel = (video: string) => pick({ video });
export const setEditModel = (edit: string) => pick({ edit });
export const setEngine = (engine: string) => pick({ engine });

/** The length, video model, edit model and upscaler an item's menus act with: the pick, else Studio's default. */
export function useItemChoices() {
  const work = useWorkDefaults(),
    models = useModels(),
    upscalers = useUpscalers();
  const first = (list: Model[]) => list.find((m) => m.state === "resident") ?? list[0];
  const of = (pick: (m: Model) => boolean) =>
    (models.isSuccess ? (models.data ?? []) : []).filter(pick);
  const dflt = (id: string | undefined, list: Model[]) =>
    (list.find((m) => m.id === id) ?? first(list))?.id;
  return {
    editModel: () =>
      dflt(
        picked.edit ?? (work.isSuccess ? work.data.editModel : undefined),
        of((m) => !!m.capabilities?.edit),
      ),
    engine: (video: boolean) => {
      const list = (upscalers.isSuccess ? upscalers.data : []).filter((e) => !video || e.videos);
      return list.find((e) => e.id === picked.engine)?.id ?? list[0]?.id;
    },
    length: () => picked.length ?? (work.isSuccess ? work.data.videoSeconds : 0),
    videoModel: () =>
      dflt(
        picked.video ?? (work.isSuccess ? work.data.videoModel : undefined),
        of((m) => m.capabilities?.kind === "video"),
      ),
  };
}

export type Options = { onJob?: (job: StoreJob) => void; frameAt?: () => number };

/** The generation requests an item's actions make. */
export function useItemJobs(options: Options) {
  const submit = useSubmit();
  const choices = useItemChoices();
  const cloud = useCloudModels();
  const run = (job: StudioRequest<"POST /api/jobs">) =>
    submit.mutate(job).then((j) => options.onJob?.(j), noop);
  /** The item's prompt and settings, without its seed, count, references or serving pool member. */
  const base = (m: StoreMedia): StoreJobInputInput => {
    const {
      seed: _seed,
      count: _count,
      references: _references,
      served: _served,
      ...s
    } = m.settings;
    return { ...s, prompt: m.prompt };
  };
  const again = (m: StoreMedia, extra: StoreJobInputInput = {}) =>
    run({
      kind: m.kind,
      model: m.model,
      provider: cloud.data?.some((c) => c.id === m.model) ? "cloud" : "radiance",
      parentId: m.id,
      action: "recreate",
      request: plain({ ...base(m), count: 1, ...extra }),
    });
  const edit = (m: StoreMedia, prompt: string) =>
    run({
      kind: "image",
      model: choices.editModel(),
      parentId: m.id,
      action: "edit",
      request: { prompt, references: [{ id: m.id, role: "reference" }], count: 1 },
    });
  const motion = (m: StoreMedia, prompt: string) =>
    run({
      kind: "video",
      model: choices.videoModel(),
      parentId: m.id,
      action: "animate",
      request: plain({
        prompt: `${prompt.toLowerCase()}, ${m.prompt}`,
        references: [{ id: m.id, role: "start" }],
        seconds: choices.length() || undefined,
      }),
    });
  const upscale = (m: StoreMedia, scale: number) =>
    run({
      kind: m.kind,
      model: choices.engine(m.kind === "video"),
      parentId: m.id,
      action: "upscale",
      request: { scale },
    });
  return { again, base, edit, motion, upscale };
}
