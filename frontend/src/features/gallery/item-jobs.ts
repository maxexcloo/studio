import { useMutation } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type {
  ChatAnimateInputInput,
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
import { hasPlugin, useMe, useWorkDefaults } from "../../queries/settings";
import { useChangeWriter } from "../viewer/change";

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
  count?: number;
  modifiers?: string[];
  size?: string;
}>("item-menus", {});
export const setLength = (length: number) => pick({ length });
export const setVideoModel = (video: string) => pick({ video });
export const setEditModel = (edit: string) => pick({ edit });
export const setEngine = (engine: string) => pick({ engine });
export const setCount = (count: number) => pick({ count });
export const setModifiers = (modifiers: string[]) => pick({ modifiers });
export const setSize = (size: string) => pick({ size });
/** An upscale's size: a scale, or a long side to reach. */
export type Size = { scale: number } | { target: number };
const sizeKey = (s: Size) => ("scale" in s ? `${s.scale}x` : String(s.target));
const sizeOf = (key: string | undefined): Size =>
  key?.endsWith("x")
    ? { scale: Number.parseInt(key) }
    : key
      ? { target: Number(key) }
      : { scale: 2 };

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
    count: () => picked.count ?? 1,
    modifiers: () => picked.modifiers ?? [],
    size: () => sizeKey(sizeOf(picked.size)),
    sizeRequest: () => sizeOf(picked.size),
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

export type Options = {
  onJob?: (job: StoreJob) => void;
  frameAt?: () => number;
};

/** The generation requests an item's actions make. */
export function useItemJobs(options: Options) {
  const submit = useSubmit();
  const choices = useItemChoices();
  const cloud = useCloudModels();
  const me = useMe(),
    writer = useChangeWriter();
  const writing = () => hasPlugin(me, "chat") && !!writer();
  const write = useMutation(() => ({
    mutationFn: (body: ChatAnimateInputInput) =>
      api.request("POST /api/plugins/chat/animate", { body }),
  }));
  const prompts = useMutation(() => ({
    mutationFn: (body: ChatAnimateInputInput) =>
      api.request("POST /api/plugins/chat/animate/prompts", { body }),
  }));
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
  const again = (m: StoreMedia, extra: StoreJobInputInput = {}, model = m.model) =>
    run({
      kind: m.kind,
      model,
      provider: cloud.data?.some((c) => c.id === model) ? "cloud" : "radiance",
      parentId: m.id,
      action: "recreate",
      request: plain({ ...base(m), count: choices.count(), ...extra }),
    });
  const edit = (m: StoreMedia, prompt: string) =>
    run({
      kind: "image",
      model: choices.editModel(),
      parentId: m.id,
      action: "edit",
      request: {
        prompt,
        references: [{ id: m.id, role: "reference" }],
        count: 1,
      },
    });
  const local = (m: StoreMedia, prompt: string) =>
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
  /** The assistant writes the motion from a theme, an instruction or a reviewed prompt. */
  const animateWith = (m: StoreMedia, extra: Partial<ChatAnimateInputInput>) =>
    write
      .mutate({
        generationModel: choices.videoModel()!,
        ids: [m.id],
        model: writer(),
        modifiers: choices.modifiers(),
        seconds: choices.length() || undefined,
        ...extra,
      })
      .then((r) => r.jobs?.[0] && options.onJob?.(r.jobs[0]), noop);
  const motion = (m: StoreMedia, text: string) =>
    writing() ? animateWith(m, { instruction: text, theme: "custom" }) : local(m, text);
  /** The motion prompt the assistant would write, to review before animating. */
  const motionPrompt = (m: StoreMedia) =>
    prompts
      .mutate({
        generationModel: choices.videoModel()!,
        ids: [m.id],
        model: writer(),
        modifiers: choices.modifiers(),
        seconds: choices.length() || undefined,
      })
      .then((r) => r.prompts?.[0], noop);
  const upscale = (m: StoreMedia, size: Size = { scale: 2 }) =>
    run({
      kind: m.kind,
      model: choices.engine(m.kind === "video"),
      parentId: m.id,
      action: "upscale",
      request: size,
    });
  return {
    again,
    animateWith,
    base,
    edit,
    motion,
    motionPrompt,
    upscale,
    writing,
  };
}
