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
import { firstReady } from "../../data/models";
import { useAssistantModel } from "../../queries/composer";
import { useUpscalers } from "../../queries/edits";
import { useSubmit } from "../../queries/jobs";
import { type MediaModel, useCloudModels, useMediaModels } from "../../queries/models";
import {
  hasPlugin,
  useMe,
  usePreferences,
  useSavePreferences,
  useWorkDefaults,
} from "../../queries/settings";
import { itemContext, joinContext } from "./suggestions";

/** Failures already show through the mutation cache's toast. */
export const noop = () => {};
/** Drops undefined fields, as the JSON request body would. */
export const json = (v: object) => JSON.parse(JSON.stringify(v)) as JSONValue;
const plain = (v: StoreJobInputInput) => json(v) as StoreJobInputInput;

/** An upscale's size: a scale, or a long side to reach. */
export type Size = { scale: number } | { target: number };
const sizeKey = (s: Size) => ("scale" in s ? `${s.scale}x` : String(s.target));
const sizeOf = (key: string | undefined): Size =>
  key?.endsWith("x")
    ? { scale: Number.parseInt(key) }
    : key
      ? { target: Number(key) }
      : { scale: 2 };

/** The length, video model, edit model, count and upscaler an item's menus act with, and the setters that keep them on the account. */
export function useItemChoices() {
  const work = useWorkDefaults(),
    preferences = usePreferences(),
    save = useSavePreferences(),
    models = useMediaModels(),
    upscalers = useUpscalers();
  const dflt = (id: string | undefined, list: MediaModel[]) =>
    (list.find((m) => m.id === id) ?? firstReady(list))?.id;
  return {
    count: () => (work.isSuccess && work.data.imageCount) || 1,
    modifiers: () => preferences.data?.modifiers ?? [],
    size: () => sizeKey(sizeOf(preferences.data?.upscaleSize)),
    sizeRequest: () => sizeOf(preferences.data?.upscaleSize),
    editModel: () =>
      dflt(
        work.isSuccess ? work.data.editModel : undefined,
        // Chat's edits run on Radiance alone.
        models.loaded("image").filter((m) => !m.cloud && !!m.caps.edit),
      ),
    engine: (video: boolean) => {
      const list = (upscalers.isSuccess ? upscalers.data : []).filter((e) => !video || e.videos);
      return list.find((e) => e.id === preferences.data?.upscaleEngine)?.id ?? list[0]?.id;
    },
    length: () => (work.isSuccess ? work.data.videoSeconds : 0),
    videoModel: () =>
      dflt(work.isSuccess ? work.data.videoModel : undefined, models.loaded("video")),
    setCount: (imageCount: number) => save.mutate({ imageCount }),
    setEditModel: (editModel: string) => save.mutate({ editModel }),
    setEngine: (upscaleEngine: string) => save.mutate({ upscaleEngine }),
    setLength: (videoSeconds: number) => save.mutate({ videoSeconds }),
    setModifiers: (modifiers: string[]) => save.mutate({ modifiers }),
    setSize: (upscaleSize: string) => save.mutate({ upscaleSize }),
    setVideoModel: (videoModel: string) => save.mutate({ videoModel }),
  };
}

export type Options = {
  onJob?: (job: StoreJob) => void;
  /** The Iterate trail an animated clip joins. */
  trail?: () => string;
  /** Extra session context (Dream card/project, Iterate trail) passed to Animate, Edit, Recreate and suggestions. */
  context?: (m: StoreMedia) => string | undefined;
  frameAt?: () => number;
  /** Where the menus show, so they hint only the keys bound there: F and D in the gallery, R and P too in the viewer. */
  keys?: "gallery" | "viewer";
};

/** The generation requests an item's actions make. */
export function useItemJobs(options: Options) {
  const submit = useSubmit();
  const choices = useItemChoices();
  const cloud = useCloudModels();
  const me = useMe(),
    writer = useAssistantModel();
  const writing = () => hasPlugin(me, "chat") && !!writer();
  /** One item's animate request, which fails with the reason Studio gives for that item. */
  const animateOne = (path: "/animate" | "/animate/prompts", body: ChatAnimateInputInput) =>
    api.request(`POST /api/plugins/chat${path}`, { body }).then((r) => {
      const error = r.prompts?.[0]?.error;
      if (error) throw new Error(error);
      return r;
    });
  // A failure reaches the app's failure notice, as every mutation's does.
  const write = useMutation(() => ({
    mutationFn: (body: ChatAnimateInputInput) => animateOne("/animate", body),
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
  const provider = (model: string | undefined) =>
    cloud.data?.some((c) => c.id === model) ? "cloud" : "radiance";
  const again = (m: StoreMedia, extra: StoreJobInputInput = {}, model = m.model) =>
    run({
      kind: m.kind,
      model,
      provider: provider(model),
      parentId: m.id,
      action: "recreate",
      request: plain({ ...base(m), count: choices.count(), ...extra }),
    });
  const edit = (m: StoreMedia, prompt: string) =>
    run({
      kind: "image",
      model: choices.editModel(),
      provider: provider(choices.editModel()),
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
      provider: provider(choices.videoModel()),
      parentId: m.id,
      action: "animate",
      request: plain({
        prompt: `${prompt.toLowerCase()}, ${m.prompt}`,
        references: [{ id: m.id, role: "start" }],
        seconds: choices.length() || undefined,
      }),
    });
  const animateBody = (m: StoreMedia, extra: Partial<ChatAnimateInputInput>) => ({
    context: joinContext(options.context?.(m), itemContext(m.id)),
    generationModel: choices.videoModel()!,
    ids: [m.id],
    model: writer(),
    modifiers: choices.modifiers(),
    seconds: choices.length() || undefined,
    trail: options.trail?.(),
    ...extra,
  });
  /** The assistant writes the motion from a template, an instruction or a reviewed prompt. */
  const animateWith = (m: StoreMedia, extra: Partial<ChatAnimateInputInput>) =>
    write
      .mutate(animateBody(m, extra))
      .then((r) => r.jobs?.[0] && options.onJob?.(r.jobs[0]), noop);
  const motion = (m: StoreMedia, text: string) =>
    writing() ? animateWith(m, { instruction: text, theme: "custom" }) : local(m, text);
  /** The motion prompt the assistant would write from a template or instruction; the caller shows a failure. */
  const motionPrompt = (m: StoreMedia, extra: Partial<ChatAnimateInputInput>) =>
    animateOne("/animate/prompts", animateBody(m, extra)).then((r) => r.prompts?.[0]?.prompt ?? "");
  /** Queues a reviewed motion prompt as it stands; the caller shows a failure. */
  const animatePrompt = (m: StoreMedia, prompt: string) =>
    animateOne("/animate", animateBody(m, { prompt })).then(
      (r) => void (r.jobs?.[0] && options.onJob?.(r.jobs[0])),
    );
  const upscale = (m: StoreMedia, size: Size = { scale: 2 }) =>
    run({
      kind: "upscale",
      model: choices.engine(m.kind === "video"),
      parentId: m.id,
      request: size,
    });
  return {
    again,
    animatePrompt,
    animateWith,
    edit,
    motion,
    motionPrompt,
    upscale,
    writing,
  };
}
