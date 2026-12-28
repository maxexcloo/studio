import { createSignal } from "solid-js";

import { api } from "../../api/client";
import type {
  ChatAnimateInputInput,
  JSONValue,
  StoreCharacter,
  StoreJob,
  StoreJobInputInput,
  StoreMedia,
  StoreRecipe,
  StudioRequest,
} from "../../api/types.gen";
import { canRun } from "../../data/models";
import { noop, ready, reportError } from "../../queries/client";
import { useAssistantModel } from "../../queries/composer";
import { useUpscalers } from "../../queries/edits";
import { useSubmit } from "../../queries/jobs";
import {
  type MediaModel,
  offered,
  useCloudModels,
  useMediaModels,
  useModels,
} from "../../queries/models";
import {
  hasPlugin,
  useMe,
  usePreferences,
  useSavePreferences,
  useStudioDefaults,
  useWorkDefaults,
} from "../../queries/settings";
import { chooseModels } from "../../ui/dialogs";
import type { MenuItem } from "../../ui/menu";
import { type Batch, byFamily, each, forSeveral } from "../../ui/menu-items";
import { toast } from "../../ui/toast";
import { type PromptSteps, shortened } from "../composer/prompt-steps";
import { automaticEditor, automaticVideo } from "./item-models";
import { itemContext } from "./suggestions";
import { imageSizes, type Size, sizeKey, sizeOf, videoFit, videoFits } from "./upscale-sizes";

/** Drops undefined fields, as the JSON request body would. */
const json = (v: object) => JSON.parse(JSON.stringify(v)) as JSONValue;
const plain = (v: StoreJobInputInput) => json(v) as StoreJobInputInput;

/** Items whose motion Studio is writing, which takes a while before their jobs exist. */
const [writingMotion, setWritingMotion] = createSignal<ReadonlySet<number>>(new Set());
const markWriting = (ids: number[], on: boolean) =>
  setWritingMotion((all) => {
    const next = new Set(all);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    return next;
  });

/** Items whose change the assistant is writing, each by the menu that asked: "edit" or "recreate". */
const [writingChange, setWritingChange] = createSignal<Readonly<Record<number, string>>>({});
/** Marks an item as having its change written until `work` settles. */
export const whileWriting = <T>(id: number, menu: "edit" | "recreate", work: Promise<T>) => {
  setWritingChange((all) => ({ ...all, [id]: menu }));
  return work.finally(() => setWritingChange(({ [id]: _done, ...rest }) => rest));
};
/** What a create menu reads while Studio writes for it, which takes a while before a job exists. */
export const writingLabel = (menu: string, id: number) =>
  menu === "animate"
    ? writingMotion().has(id)
      ? "Writing Motion…"
      : undefined
    : writingChange()[id] === menu
      ? menu === "edit"
        ? "Writing Edit…"
        : "Writing Change…"
      : undefined;

/** The count picked in an item's Recreate menu, which lasts the session. */
const [counts, setCounts] = createSignal<Readonly<Record<number, number>>>({});

/**
 * The length, video model, edit model, count and upscaler an item's menus act with, and the setters
 * that keep them on the account. An unset model is Automatic: Studio's default, else one that
 * suits the item.
 */
export function useItemChoices() {
  const work = useWorkDefaults(),
    studio = useStudioDefaults(),
    preferences = usePreferences(),
    save = useSavePreferences(),
    local = useModels(),
    models = useMediaModels(),
    upscalers = useUpscalers();
  const editors = () => models.loaded("image").filter((m) => !!m.caps.edit);
  const family = (m: StoreMedia) => local.data?.find((x) => x.id === m.model)?.familyName;
  const saved = (id: string | undefined, list: MediaModel[]) => list.find((m) => m.id === id);
  // An unset model names Studio's default where it has one, as Settings does; without one it
  // names the model Studio picks for the items, while it picks one for them all.
  const unset = (
    id: string | undefined,
    list: MediaModel[],
    items: StoreMedia[],
    pick: (m: StoreMedia) => MediaModel | undefined,
  ) => {
    const m = saved(id, list);
    if (m) return `Default · ${m.name}`;
    const [automatic, other] = new Set(items.map(pick));
    return automatic && !other ? `Automatic · ${automatic.name}` : "Automatic";
  };
  const editModel = (m: StoreMedia) =>
    (saved(preferences.data?.editModel, editors()) ?? automaticEditor(editors(), family(m)))?.id;
  return {
    /** The item's own count, unless its Recreate menu picked another. */
    count: (m: StoreMedia) => counts()[m.id] ?? m.settings.count ?? 1,
    setCount: (m: StoreMedia, count: number) => setCounts((all) => ({ ...all, [m.id]: count })),
    modifiers: () => preferences.data?.modifiers ?? [],
    size: () => sizeKey(sizeOf(preferences.data?.upscaleSize)),
    sizeRequest: () => sizeOf(preferences.data?.upscaleSize),
    editModel,
    /** The account's own Edit model, empty on Automatic. */
    editChoice: () => saved(preferences.data?.editModel, editors())?.id ?? "",
    /** The source's LoRAs, which an editor of its family runs with. */
    editLoras: (m: StoreMedia) => {
      const editor = editors().find((x) => x.id === editModel(m));
      return editor && editor.family === family(m) ? m.settings.loras : undefined;
    },
    engine: (video: boolean) => {
      const list = (upscalers.isSuccess ? upscalers.data : []).filter((e) => !video || e.videos);
      return list.find((e) => e.id === preferences.data?.upscaleEngine)?.id ?? list[0]?.id;
    },
    /** The upscalers that make a larger copy of a clip. */
    videoEngines: (m: StoreMedia) =>
      (upscalers.isSuccess ? upscalers.data : []).filter(
        (e) => e.videos && videoFits(m, e).length > 0,
      ),
    length: () => (work.isSuccess ? work.data.videoSeconds : 0),
    videoModel: (m: StoreMedia) =>
      (
        saved(work.isSuccess ? work.data.videoModel : undefined, models.loaded("video")) ??
        automaticVideo(models.loaded("video"), m.model)
      )?.id,
    /** The account's own video model, empty on Automatic. */
    videoChoice: () => saved(preferences.data?.videoModel, models.loaded("video"))?.id ?? "",
    /** What the Edit menu's unset Model comes to for the items. */
    editUnset: (items: StoreMedia[]) => {
      const list = editors();
      return unset(undefined, list, items, (m) => automaticEditor(list, family(m)));
    },
    videoUnset: (items: StoreMedia[]) => {
      const list = models.loaded("video");
      return unset(studio.data?.videoModel, list, items, (m) => automaticVideo(list, m.model));
    },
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
  /** The frame a clip shows in the viewer; none elsewhere. */
  frameAt?: () => number | undefined;
  /** Where the menus show, so they hint only the keys bound there: F and D in the gallery, R and P too in the viewer. */
  keys?: "gallery" | "viewer";
  /** What a character just made from the item offers, in place of opening it. */
  onCharacter?: (c: StoreCharacter) => { label: string; onClick: () => void } | undefined;
  /** Called as an action takes the item to the composer. */
  onCompose?: () => void;
  /** Accepts an item the page a viewer opened over holds back, as Dream does its discards; none for any other. */
  accept?: (m: StoreMedia) => (() => unknown) | undefined;
};

/** The generation requests an item's actions make. */
export function useItemJobs(options: Options) {
  const submit = useSubmit();
  const choices = useItemChoices();
  const cloud = useCloudModels(),
    models = useMediaModels(),
    upscalers = useUpscalers();
  const me = useMe(),
    writer = useAssistantModel();
  const writing = () =>
    hasPlugin(me, "chat") && !!me.data?.access.features?.promptAssistant && !!writer();
  /** One item's animate request, which fails with the reason Studio gives for that item. */
  const animateOne = (path: "/animate" | "/animate/prompts", body: ChatAnimateInputInput) =>
    api.request(`POST /api/plugins/chat${path}`, { body }).then((r) => {
      const error = r.prompts?.[0]?.error;
      if (error) throw new Error(error);
      return r;
    });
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
  // LoRAs, a voice and the tuned settings (steps, guidance, sampler, scheduler and rebalance)
  // belong to the item's model, so another model runs without them on its own defaults, and with
  // instructions only where it takes them. A clip is one a request, so audio has no count.
  const again = (m: StoreMedia, extra: StoreJobInputInput = {}, model = m.model) =>
    run({
      kind: m.kind,
      model,
      provider: provider(model),
      parentId: m.id,
      action: "recreate",
      request: plain({
        ...base(m),
        ...(model !== m.model && {
          guidance: undefined,
          loras: undefined,
          rebalance: undefined,
          strength: undefined,
          feather: undefined,
          sampler: undefined,
          scheduler: undefined,
          steps: undefined,
          voice: undefined,
          ...(!models.loaded("audio").find((x) => x.id === model)?.caps.instructions && {
            instructions: undefined,
          }),
        }),
        count: m.kind === "audio" ? undefined : choices.count(m),
        ...extra,
      }),
    });
  /** Runs an item's prompt again on a recipe, with its references where the recipe's model takes them. */
  const withRecipe = (m: StoreMedia, r: Pick<StoreRecipe, "model" | "settings">) => {
    const takes =
      m.kind !== "image" || !!models.loaded("image").find((x) => x.id === r.model)?.caps.edit;
    return run({
      kind: m.kind,
      model: r.model,
      provider: provider(r.model),
      parentId: m.id,
      action: "recreate",
      request: plain({
        ...r.settings,
        prompt: m.prompt,
        negative: m.settings.negative,
        instructions: m.settings.instructions,
        references: takes ? m.settings.references : undefined,
        count: m.kind === "audio" ? undefined : choices.count(m),
      }),
    });
  };
  const edit = (m: StoreMedia, prompt: string, history?: PromptSteps) =>
    run({
      kind: "image",
      model: choices.editModel(m),
      provider: provider(choices.editModel(m)),
      parentId: m.id,
      action: "edit",
      request: plain({
        prompt,
        history,
        references: [{ id: m.id, role: "reference" }],
        count: 1,
        loras: choices.editLoras(m),
      }),
    });
  /** A clip remade with a change on a video model that takes it as its reference clip. */
  const editClip = (m: StoreMedia, prompt: string, model: string, history?: PromptSteps) =>
    run({
      kind: "video",
      model,
      provider: provider(model),
      parentId: m.id,
      action: "edit",
      request: plain({ prompt, history, references: [{ id: m.id, role: "video" }] }),
    });
  const local = (m: StoreMedia, prompt: string) =>
    run({
      kind: "video",
      model: choices.videoModel(m),
      provider: provider(choices.videoModel(m)),
      parentId: m.id,
      action: "animate",
      request: plain({
        prompt: `${prompt.toLowerCase()}, ${m.prompt}`,
        references: [{ id: m.id, role: "start" }],
        seconds: choices.length() || undefined,
      }),
    });
  const animateBody = (m: StoreMedia, extra: Partial<ChatAnimateInputInput>) => ({
    context: itemContext(m.id) || undefined,
    generationModel: choices.videoModel(m)!,
    ids: [m.id],
    model: writer(),
    modifiers: choices.modifiers(),
    seconds: choices.length() || undefined,
    trail: options.trail?.(),
    ...extra,
  });
  /**
   * The assistant writes each item's motion from a template or an instruction and queues them in
   * one batch, skipping items already being written; resolves with the IDs it failed on. Guide text
   * goes along only for one item, as it is that item's.
   */
  const animateWith = (ms: StoreMedia[], extra: Partial<ChatAnimateInputInput>) => {
    const fresh = ms.filter((m) => !writingMotion().has(m.id));
    const ids = fresh.map((m) => m.id);
    if (!fresh[0]) return Promise.resolve([]);
    const body = animateBody(fresh[0], extra);
    markWriting(ids, true);
    // Sent outside a mutation, whose pending state would hold back the mark until it lands.
    return api
      .request("POST /api/plugins/chat/animate", {
        body: { ...body, ids, context: ids.length > 1 ? undefined : body.context },
      })
      .then(
        (r) => {
          r.jobs?.forEach((j) => options.onJob?.(j));
          const failed = (r.prompts ?? []).filter((p) => p.error);
          if (failed[0]) toast.error(failed[0].error!);
          const [chosen] = r.prompts ?? [];
          if (chosen?.summary && r.prompts!.length === 1) toast(chosen.summary);
          return failed.map((p) => p.id);
        },
        (e) => {
          reportError(e);
          return ids;
        },
      )
      .finally(() => markWriting(ids, false));
  };
  const motion = (m: StoreMedia, text: string) =>
    writing() ? animateWith([m], { instruction: text, theme: "custom" }) : local(m, text);
  /** The motion prompt the assistant would write from a template or instruction; the caller shows a failure. */
  const motionPrompt = (m: StoreMedia, extra: Partial<ChatAnimateInputInput>) =>
    animateOne("/animate/prompts", animateBody(m, extra)).then((r) => ({
      prompts: [r.prompts?.[0]?.prompt ?? ""],
      summary: r.prompts?.[0]?.summary,
      made: {
        step: "written" as const,
        model: r.prompts?.[0]?.writer,
        detail: shortened(extra.instruction),
      },
    }));
  /** Queues a reviewed motion prompt as it stands; the caller shows a failure. */
  const animatePrompt = (m: StoreMedia, prompt: string, steps?: PromptSteps) =>
    animateOne("/animate", animateBody(m, { prompt, steps })).then(
      (r) => void (r.jobs?.[0] && options.onJob?.(r.jobs[0])),
    );
  /**
   * Upscales an item. A clip takes the size its upscaler can make of it (the largest when the size
   * asked for doesn't fit), on the upscaler asked for if it makes one, else the first that does; an
   * image takes a scale or a target above its long side that its upscaler runs, else the first
   * size it does.
   */
  const upscale = (m: StoreMedia, size: Size = { scale: 2 }, model?: string) => {
    if (m.kind === "video") {
      const engines = choices.videoEngines(m);
      const engine = engines.find((e) => e.id === (model ?? choices.engine(true))) ?? engines[0];
      const fit = engine && videoFit(m, engine, size);
      if (!engine || !fit) return void toast.error("Already at the largest size this can upscale.");
      return run({
        kind: "upscale",
        model: engine.id,
        parentId: m.id,
        request: { scale: fit.scale },
      });
    }
    const id = model ?? choices.engine(false);
    const engine = ready(upscalers)?.find((e) => e.id === id);
    const sizes = engine ? imageSizes(m, engine) : [];
    return run({
      kind: "upscale",
      model: id,
      parentId: m.id,
      // A size this upscaler can't run, or one that makes nothing larger, runs as the first it can.
      request: sizes.find((s) => sizeKey(s) === sizeKey(size)) ?? sizes[0] ?? { scale: 2 },
    });
  };
  return {
    again,
    rerun: useRerun(),
    animatePrompt,
    animateWith,
    edit,
    editClip,
    motion,
    motionPrompt,
    upscale,
    withRecipe,
    writing,
  };
}

/**
 * A prompt with a change added: at the end of an H3 prompt's description, ahead of its sound
 * sections, else at its end.
 */
export const withChange = (prompt: string, change: string) => {
  const at = prompt.indexOf("\noverall_soundscape:");
  return at < 0
    ? `${prompt}, ${change}`
    : `${prompt.slice(0, at).trimEnd()} ${change}${prompt.slice(at)}`;
};

/**
 * An action that runs an item again on its own model: as it is while that model can run, else a
 * list of the models of its kind that can, its family first, and greyed when there are none.
 * `pick` lists every runnable model (including the item's own when runnable), then Original Model
 * and Choose… (to run several) after a divider, the row's own label running the item's own model.
 * On several items it runs on those that `can`, each on its own model or on the one picked.
 */
function useRerun() {
  const local = useModels(),
    cloud = useCloudModels(),
    models = useMediaModels();
  return (
    m: StoreMedia,
    row: MenuItem,
    run: (m: StoreMedia, model?: string) => void,
    {
      can = (x) => !!x.prompt,
      pick = false,
    }: { can?: (m: StoreMedia) => boolean; pick?: boolean } = {},
  ): MenuItem => {
    const list = models.loaded(m.kind as "image" | "video" | "audio");
    const ownOf = (x: StoreMedia) => list.find((y) => y.id === x.model);
    const own = ownOf(m);
    // An item with no model, or one whose models are still loading, runs as it is.
    const runsAsIs = (x: StoreMedia) => {
      const its = ownOf(x);
      return !x.model || (its ? canRun(its) : !local.isSuccess || !cloud.isSuccess);
    };
    // Speech and music take different text, so a clip runs only on models of its own kind.
    const takes = (x: StoreMedia, model: MediaModel) =>
      x.kind !== "audio" || (!!ownOf(x) && model.caps.audioKind === ownOf(x)!.caps.audioKind);
    const base: MenuItem = { ...row, disabled: !can(m), several: each((x) => run(x), can) };
    const available = offered(list).filter((x) => canRun(x) && takes(m, x));
    const others = available.filter((x) => x.id !== m.model);
    if (runsAsIs(m) && !(pick && others[0])) return { ...base, onSelect: () => run(m) };
    if (!others[0]) return { ...base, disabled: true };
    const onOwn = each(
      (x) => run(x),
      (x) => can(x) && runsAsIs(x),
    );
    const original: MenuItem = {
      label: "Original Model",
      hint: own?.name,
      disabled: !runsAsIs(m),
      divider: true,
      onSelect: () => run(m),
      several: (batch) => ({
        ...onOwn(batch),
        hint: batch.items.every((x) => x.model === m.model) ? own?.name : undefined,
      }),
    };
    const rows = byFamily(
      available,
      (model) => {
        const on = (x: StoreMedia) => run(x, model.id === x.model ? undefined : model.id);
        return {
          label: model.name,
          onSelect: () => on(m),
          several: each(on, (x) => can(x) && takes(x, model)),
        };
      },
      local.data?.find((x) => x.id === m.model)?.familyName,
    );
    const ownInRows = available.some((x) => x.id === m.model);
    const choose = pick && (runsAsIs(m) || others[1]);
    return {
      ...base,
      ...(runsAsIs(m) && { split: true, onSelect: () => run(m) }),
      items: [
        ...rows,
        original,
        ...(choose
          ? [
              {
                ...chooseModels("Run", ownInRows ? rows : [...rows, original]),
                several: (batch: Batch) =>
                  chooseModels("Run", forSeveral([...rows, original], batch)),
              },
            ]
          : []),
      ],
    };
  };
}
