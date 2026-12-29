import { createSignal } from "solid-js";

import { api } from "../../api/client";
import type {
  AssistantAnimateInputInput,
  QueueUpscaleEngine,
  StoreCharacter,
  StoreJob,
  StoreJobInputInput,
  StoreLoRA,
  StoreMedia,
  StoreProvider,
  StoreRecipe,
  StudioRequest,
} from "../../api/types.gen";
import { modelWaitShort } from "../../data/model-wait";
import { canRun, firstReady } from "../../data/models";
import { noop, ready, reportError } from "../../queries/client";
import { useAssistantModel } from "../../queries/composer";
import { useUpscalers } from "../../queries/edits";
import { useSubmit } from "../../queries/jobs";
import { likeAnimated } from "../../queries/media";
import {
  type MediaModel,
  offered,
  useCloudModels,
  useMediaModels,
  useModels,
} from "../../queries/models";
import { useMe, usePreferences, useSavePreferences } from "../../queries/settings";
import { type ClassKind, useModelClasses, useWorkDefaults } from "../../queries/work";
import { chooseModels, chooseRows } from "../../ui/dialogs";
import type { MenuItem } from "../../ui/menu";
import { type Batch, byHeading, each, forSeveral } from "../../ui/menu-items";
import { toast } from "../../ui/toast";
import { type PromptSteps, shortened } from "../composer/prompt-steps";
import { automaticEditor, automaticVideo } from "./item-models";
import { plain, recipeRequest, rerunRequest, takesSource } from "./rerun";
import { itemContext } from "./suggestions";
import { imageSizes, type Size, sizeKey, sizeOf, videoFit, videoFits } from "./upscale-sizes";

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
export const writingLabel = (menu: string, id: number) => {
  const writing =
    menu === "animate"
      ? writingMotion().has(id) && "Writing Motion…"
      : writingChange()[id] === menu && (menu === "edit" ? "Writing Edit…" : "Writing Change…");
  return writing ? modelWaitShort() || writing : undefined;
};

/** The count picked in an item's Recreate menu, which lasts the session. */
const [counts, setCounts] = createSignal<Readonly<Record<number, number>>>({});

/** The menus that make a change on a model and LoRAs chosen above it. */
export type Menu = "animate" | "edit";
/** What was picked in an item's Edit and Animate menus, which lasts the session; LoRAs are for the model they were picked on. */
type Picked = { model?: string; loras?: { model: string; list: StoreLoRA[] } };
const [picks, setPicks] = createSignal<Readonly<Record<string, Picked>>>({});
const pickOf = (m: StoreMedia, menu: Menu) => picks()[`${menu}:${m.id}`];
const pick = (items: StoreMedia[], menu: Menu, patch: Picked) =>
  setPicks((all) => ({
    ...all,
    ...Object.fromEntries(
      items.map((m) => [`${menu}:${m.id}`, { ...all[`${menu}:${m.id}`], ...patch }]),
    ),
  }));

/**
 * The models, LoRAs and count an item's menus act with, kept for the session, and the length and
 * upscaler, which their setters keep on the account. A model not picked for the item is the
 * account's own, else Automatic: Studio's default, else one that suits the item.
 */
export function useItemChoices() {
  const work = useWorkDefaults(),
    me = useMe(),
    preferences = usePreferences(),
    save = useSavePreferences(),
    local = useModels(),
    models = useMediaModels(),
    classes = useModelClasses(),
    upscalers = useUpscalers();
  const editors = () => models.loaded("image").filter((m) => !!m.caps.edit);
  const family = (m: StoreMedia) => local.data?.find((x) => x.id === m.model)?.familyName;
  /** The model a choice names in a list; `kind` where it may name Fast or Quality. */
  const saved = (id: string | undefined, list: MediaModel[], kind?: ClassKind) => {
    const named = kind ? classes.resolve(kind, id) : id;
    return list.find((m) => m.id === named);
  };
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
  const usualEditor = (m: StoreMedia) =>
    saved(preferences.data?.editModel, editors(), "edit") ?? automaticEditor(editors(), family(m));
  const editModel = (m: StoreMedia) =>
    (saved(pickOf(m, "edit")?.model, editors(), "edit") ?? usualEditor(m))?.id;
  const usualVideo = () =>
    work.isSuccess && !work.data.videoAutomatic ? work.data.videoModel : undefined;
  const videoModel = (m: StoreMedia) => {
    const list = models.loaded("video");
    return (
      saved(pickOf(m, "animate")?.model, list, "video") ??
      saved(usualVideo(), list) ??
      automaticVideo(list, m.model)
    )?.id;
  };
  /** The video models that change a clip. */
  const clipEditors = (m: StoreMedia) =>
    offered(models.loaded("video"), pickOf(m, "edit")?.model).filter((x) => !!x.caps.videoClips);
  // Its own where it takes a clip, else the Animate menu's, else the first ready one.
  const usualClipEditor = (m: StoreMedia) => {
    const takers = clipEditors(m);
    return saved(m.model, takers) ?? saved(videoModel(m), takers) ?? firstReady(takers);
  };
  const clipModel = (m: StoreMedia) =>
    (saved(pickOf(m, "edit")?.model, clipEditors(m)) ?? usualClipEditor(m))?.id;
  const runsOn = (m: StoreMedia, menu: Menu) =>
    menu === "animate" ? videoModel(m) : m.kind === "video" ? clipModel(m) : editModel(m);
  /** Whether an edit runs with the source's LoRAs: on a picture editor of its family, or a clip's own model. */
  const carried = (m: StoreMedia, model: MediaModel) =>
    m.kind === "video" ? model.id === m.model : model.family === family(m);
  /** The LoRAs the menu's next run takes, none for a model or an account that has none. */
  const loras = (m: StoreMedia, menu: Menu): StoreLoRA[] | undefined => {
    const kind = menu === "edit" && m.kind === "image" ? "image" : "video";
    const model = saved(runsOn(m, menu), models.loaded(kind));
    if (!model?.caps.loras || me.data?.access.features?.loras === false) return undefined;
    const picked = pickOf(m, menu)?.loras;
    if (picked?.model === model.id) return picked.list;
    return menu === "edit" && carried(m, model) ? (m.settings.loras ?? []) : [];
  };
  return {
    classes,
    /** The item's own count, unless its Recreate menu picked another. */
    count: (m: StoreMedia) => counts()[m.id] ?? m.settings.count ?? 1,
    setCount: (m: StoreMedia, count: number) => setCounts((all) => ({ ...all, [m.id]: count })),
    modifiers: () => preferences.data?.modifiers ?? [],
    size: () => sizeKey(sizeOf(preferences.data?.upscaleSize)),
    sizeRequest: () => sizeOf(preferences.data?.upscaleSize),
    /** The strength upscales run at on an upscaler that takes one. */
    strength: () => preferences.data?.upscaleStrength ?? 1,
    editModel,
    clipEditors,
    clipModel,
    runsOn,
    loras,
    /** The LoRAs picked for the menu's next run, none where it still has what it starts with. */
    pickedLoras: (m: StoreMedia, menu: Menu) =>
      pickOf(m, menu)?.loras?.model === runsOn(m, menu) ? loras(m, menu) : undefined,
    /** Whether an edit's LoRAs start with the source's. */
    carries: (m: StoreMedia) => {
      const model = saved(runsOn(m, "edit"), models.loaded(m.kind === "video" ? "video" : "image"));
      return !!model && carried(m, model);
    },
    /** The account's own Edit model, empty on Automatic. */
    editChoice: () => saved(preferences.data?.editModel, editors(), "edit")?.id ?? "",
    /** The model picked for the items, empty for the usual one and undefined where they differ. */
    picked: (items: StoreMedia[], menu: Menu, list: MediaModel[]) => {
      const [first, other] = new Set(
        items.map((m) => saved(pickOf(m, menu)?.model, list)?.id ?? ""),
      );
      return other === undefined ? first : undefined;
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
    videoModel,
    /** What a menu's Model comes to for the items while none is picked. */
    unpicked: (items: StoreMedia[], menu: Menu) => {
      if (menu === "animate") {
        const list = models.loaded("video");
        return unset(usualVideo(), list, items, (m) => automaticVideo(list, m.model));
      }
      return items[0]?.kind === "video"
        ? unset(undefined, [], items, usualClipEditor)
        : unset(
            classes.resolve("edit", preferences.data?.editModel),
            editors(),
            items,
            usualEditor,
          );
    },
    setModel: (items: StoreMedia[], menu: Menu, model: string) =>
      pick(items, menu, { model: model || undefined }),
    setLoras: (items: StoreMedia[], menu: Menu, list: StoreLoRA[]) => {
      const model = items[0] && runsOn(items[0], menu);
      if (model) pick(items, menu, { loras: { model, list } });
    },
    setEngine: (upscaleEngine: string) => save.mutate({ upscaleEngine }),
    setLength: (videoSeconds: number) => save.mutate({ videoSeconds }),
    setModifiers: (modifiers: string[]) => save.mutate({ modifiers }),
    setSize: (upscaleSize: string) => save.mutate({ upscaleSize }),
    /** Full strength is the default, so choosing it keeps none. */
    setStrength: (strength: number) =>
      save.mutate({ upscaleStrength: strength === 1 ? null : strength }),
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
  /** What a character just given the item offers, in place of using them in the composer. */
  onCharacter?: (c: StoreCharacter) => { label: string; onClick: () => void } | undefined;
  /** Called with the pictures Animate likes as it starts, for a deck's own mark. */
  onLike?: (items: StoreMedia[]) => void;
  /** Called as an action takes the item to the composer. */
  onCompose?: () => void;
  /** Accepts an item the page a viewer opened over holds back, as Dream does its discards; none for any other. */
  accept?: (m: StoreMedia) => (() => unknown) | undefined;
  /** Accepts the waiting Dream card that holds an item, which collecting it does first; none for any other. */
  keep?: (m: StoreMedia) => (() => Promise<boolean>) | undefined;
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
  const writing = () => !!me.data?.access.features?.promptAssistant && !!writer();
  /** One item's animate request, which fails with the reason Studio gives for that item. */
  const animateOne = (path: "/animate" | "/animate/prompts", body: AssistantAnimateInputInput) =>
    api.request(`POST /api/assistant${path}`, { body }).then((r) => {
      const error = r.prompts?.[0]?.error;
      if (error) throw new Error(error);
      return r;
    });
  const run = (job: StudioRequest<"POST /api/jobs">) =>
    submit.mutate(job).then((j) => options.onJob?.(j), noop);
  const provider = (model: string | undefined): StoreProvider =>
    cloud.data?.some((c) => c.id === model) ? "cloud" : "radiance";
  /** An item's run again on its own model or another, keeping the pictures it was made from. */
  const rerunJob = (m: StoreMedia, extra: StoreJobInputInput = {}, model = m.model) => ({
    kind: m.kind,
    model,
    provider: provider(model),
    request: rerunRequest(
      m,
      choices.count(m),
      extra,
      model === m.model
        ? undefined
        : models.loaded(m.kind as "image" | "video" | "audio").find((x) => x.id === model),
    ),
  });
  const again = (m: StoreMedia, extra: StoreJobInputInput = {}, model = m.model) =>
    run({ ...rerunJob(m, extra, model), parentId: m.id, action: "recreate" });
  /** Whether a recipe's model takes what the item was made from. */
  const recipeTakes = (m: StoreMedia, r: Pick<StoreRecipe, "model">) => {
    const model = models
      .loaded(m.kind as "image" | "video" | "audio")
      .find((x) => x.id === r.model);
    return !!m.prompt && (!model || takesSource(m, model));
  };
  /** Runs an item's prompt and source again on a recipe, or on its own model with LoRAs alone. */
  const withRecipe = (m: StoreMedia, r: Pick<StoreRecipe, "model" | "settings">) =>
    r.model
      ? run({
          kind: m.kind,
          model: r.model,
          provider: provider(r.model),
          parentId: m.id,
          action: "recreate",
          request: recipeRequest(m, choices.count(m), r),
        })
      : again(m, { loras: r.settings.loras });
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
        loras: choices.loras(m, "edit"),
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
      request: plain({
        prompt,
        history,
        references: [{ id: m.id, role: "video" }],
        loras: choices.loras(m, "edit"),
      }),
    });
  /** Animating a picture likes it at once, in place: nothing closes or moves on. */
  const like = (items: StoreMedia[]) => {
    likeAnimated(items);
    options.onLike?.(items.filter((m) => m.kind === "image"));
  };
  const local = (m: StoreMedia, prompt: string) => {
    like([m]);
    return run({
      kind: "video",
      model: choices.videoModel(m),
      provider: provider(choices.videoModel(m)),
      parentId: m.id,
      action: "animate",
      request: plain({
        prompt: `${prompt.toLowerCase()}, ${m.prompt}`,
        references: [{ id: m.id, role: "start" }],
        loras: choices.loras(m, "animate"),
        seconds: choices.length() || undefined,
      }),
    });
  };
  const animateBody = (m: StoreMedia, extra: Partial<AssistantAnimateInputInput>) => ({
    context: itemContext(m.id) || undefined,
    generationModel: choices.videoModel(m)!,
    ids: [m.id],
    loras: choices.loras(m, "animate"),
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
  const animateWith = (ms: StoreMedia[], extra: Partial<AssistantAnimateInputInput>) => {
    const fresh = ms.filter((m) => !writingMotion().has(m.id));
    if (!fresh[0]) return Promise.resolve([]);
    like(fresh);
    // Those on one model and its LoRAs go together.
    const groups = new Map<string, StoreMedia[]>();
    for (const m of fresh) {
      const key = JSON.stringify([choices.videoModel(m), choices.loras(m, "animate")]);
      groups.set(key, [...(groups.get(key) ?? []), m]);
    }
    return Promise.all([...groups.values()].map((group) => animateAlike(group, extra))).then(
      (failed) => failed.flat(),
    );
  };
  const animateAlike = (fresh: StoreMedia[], extra: Partial<AssistantAnimateInputInput>) => {
    const ids = fresh.map((m) => m.id);
    const body = animateBody(fresh[0]!, extra);
    markWriting(ids, true);
    // Sent outside a mutation, whose pending state would hold back the mark until it lands.
    return api
      .request("POST /api/assistant/animate", {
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
  const motionPrompt = (m: StoreMedia, extra: Partial<AssistantAnimateInputInput>) =>
    animateOne("/animate/prompts", animateBody(m, extra)).then((r) => {
      const [written] = r.prompts ?? [];
      const steps = written?.steps ?? [];
      return {
        prompts: [written?.prompt ?? ""],
        summary: written?.summary,
        from: steps.slice(0, -1),
        made: steps.at(-1) ?? {
          step: "written" as const,
          model: written?.writer,
          detail: shortened(extra.instruction),
        },
      };
    });
  /** Queues a reviewed motion prompt as it stands; the caller shows a failure. */
  const animatePrompt = (m: StoreMedia, prompt: string, steps?: PromptSteps) => {
    like([m]);
    return animateOne("/animate", animateBody(m, { prompt, steps })).then(
      (r) => void (r.jobs?.[0] && options.onJob?.(r.jobs[0])),
    );
  };
  /**
   * Upscales an item. A clip takes the size its upscaler can make of it (the largest when the size
   * asked for doesn't fit), on the upscaler asked for if it makes one, else the first that does; an
   * image takes a scale or a target above its long side that its upscaler runs, else the first
   * size it does. It runs at the strength asked for, where its upscaler takes one.
   */
  const upscale = (
    m: StoreMedia,
    size: Size = { scale: 2 },
    model?: string,
    strength = choices.strength(),
  ) => {
    const at = (e?: QueueUpscaleEngine) => (e?.strength && strength !== 1 ? { strength } : {});
    if (m.kind === "video") {
      const engines = choices.videoEngines(m);
      const engine = engines.find((e) => e.id === (model ?? choices.engine(true))) ?? engines[0];
      const fit = engine && videoFit(m, engine, size);
      if (!engine || !fit) return void toast.error("Already at the largest size this can upscale.");
      return run({
        kind: "upscale",
        model: engine.id,
        parentId: m.id,
        request: { scale: fit.scale, ...at(engine) },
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
      request: {
        ...(sizes.find((s) => sizeKey(s) === sizeKey(size)) ?? sizes[0] ?? { scale: 2 }),
        ...at(engine),
      },
    });
  };
  return {
    again,
    rerunJob,
    recipeTakes,
    ...useRerun(),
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

/** Which models can run an item again, and the menu rows that do. */
function useRerun() {
  const local = useModels(),
    cloud = useCloudModels(),
    models = useMediaModels();
  const list = (m: StoreMedia) => models.loaded(m.kind as "image" | "video" | "audio");
  const ownOf = (m: StoreMedia) => list(m).find((x) => x.id === m.model);
  // An item with no model, or one whose models are still loading, runs as it is.
  const runsAsIs = (m: StoreMedia) => {
    const own = ownOf(m);
    return !m.model || (own ? canRun(own) : !local.isSuccess || !cloud.isSuccess);
  };
  // An edit or animated clip runs only where its source goes too, and speech and music take
  // different text, so a sound runs only on models of its own kind.
  const takes = (m: StoreMedia, model: MediaModel) =>
    takesSource(m, model) &&
    (m.kind !== "audio" || (!!ownOf(m) && model.caps.audioKind === ownOf(m)!.caps.audioKind));
  type Run = (m: StoreMedia, model?: string) => void;

  /**
   * An action that runs an item again on its own model: as it is while that model can run, else a
   * list of the models of its kind that can, under their headings, and greyed when there are none.
   * It lists every runnable model (including the item's own when runnable), then Original Model
   * and Choose… (to run several) after a divider, the row's own label running the item's own model.
   * On several items it runs on those that `can`, each on its own model or on the one picked.
   */
  const rerun = (
    m: StoreMedia,
    row: MenuItem,
    run: Run,
    can: (m: StoreMedia) => boolean = (x) => !!x.prompt,
  ): MenuItem => {
    const own = ownOf(m);
    const base: MenuItem = { ...row, disabled: !can(m), several: each((x) => run(x), can) };
    const available = offered(list(m)).filter((x) => canRun(x) && takes(m, x));
    const others = available.filter((x) => x.id !== m.model);
    if (runsAsIs(m) && !others[0]) return { ...base, onSelect: () => run(m) };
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
    const rows = byHeading(available, (model) => {
      const on = (x: StoreMedia) => run(x, model.id === x.model ? undefined : model.id);
      return {
        label: model.name,
        onSelect: () => on(m),
        several: each(on, (x) => can(x) && takes(x, model)),
      };
    });
    const ownInRows = available.some((x) => x.id === m.model);
    return {
      ...base,
      ...(runsAsIs(m) && { split: true, onSelect: () => run(m) }),
      items: [
        ...rows,
        original,
        ...(runsAsIs(m) || others[1]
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

  /**
   * The models an item can be tried on other than its own, under their headings, then Choose… to tick
   * several, which `together` takes at once; for a batch, those any of its items isn't on.
   */
  const others = (
    m: StoreMedia,
    run: Run,
    { batch, together }: { batch?: Batch; together?: (models: MediaModel[]) => void } = {},
  ): MenuItem[] => {
    const items = batch?.items ?? [m];
    const rows = byHeading(
      offered(list(m)).filter(
        (x) => canRun(x) && items.some((i) => i.model !== x.id && takes(i, x)),
      ),
      (model) => ({
        label: model.name,
        model,
        onSelect: () => run(m, model.id),
        several: each(
          (x) => run(x, model.id === x.model ? undefined : model.id),
          (x) => !!x.prompt && takes(x, model),
        ),
      }),
    );
    const listed = batch ? forSeveral(rows, batch) : rows;
    if (!rows[1]) return listed;
    const choose =
      together && !batch
        ? chooseRows("Choose Models", "Compare", rows, (picked) =>
            together(picked.map((r) => r.model)),
          )
        : chooseModels("Run", listed);
    return [...listed, { ...choose, divider: true }];
  };
  return { others, rerun, runsAsIs };
}
