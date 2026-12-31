import { createSignal } from "solid-js";

import { api } from "../../../api/client";
import type {
  AssistantAnimateInputInput,
  JobrequestUpscaleEngine,
  StoreCharacter,
  StoreJob,
  StoreJobInputInput,
  StoreMedia,
  StoreProvider,
  StoreRecipe,
  StudioRequest,
} from "../../../api/types.gen";
import { useItemChoices } from "../../../app/items/item-choices";
import { imageSizes, type Size, sizeKey, videoFit } from "../../../app/items/upscale-sizes";
import { modelWaitShort } from "../../../data/models/model-wait";
import { canRun } from "../../../data/models/models";
import { onAccountReset } from "../../../lib/saved/account-reset";
import { useMe } from "../../../queries/account/settings";
import { noop, ready, reportError } from "../../../queries/client/client";
import { useSubmit } from "../../../queries/jobs/jobs";
import { likeAnimated } from "../../../queries/media/media";
import { useAssistantModel } from "../../../queries/models/assistant";
import {
  type MediaModel,
  offered,
  useCloudModels,
  useMediaModels,
  useModels,
  useUpscalers,
} from "../../../queries/models/models";
import { chooseModels, chooseRows } from "../../../ui/dialogs/dialogs";
import type { MenuItem } from "../../../ui/menus/menu";
import { type Batch, byHeading, each, forSeveral } from "../../../ui/menus/menu-items";
import { toast } from "../../../ui/notices/toast";
import { type PromptSteps, shortened } from "../../composer/draft/prompt-steps";
import { plain, recipeRequest, rerunRequest, takesSource } from "./rerun";
import { itemContext } from "./suggestions";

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
onAccountReset(() => {
  setWritingChange({});
  setWritingMotion(new Set<number>());
});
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
  const again = (m: StoreMedia, extra: StoreJobInputInput = {}, model?: string) => {
    const chosen = model ?? choices.recreateModel(m) ?? m.model;
    if (model === undefined) choices.noteFallback(m, "recreate");
    return run({ ...rerunJob(m, extra, chosen), parentId: m.id, action: "recreate" });
  };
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
      : again(m, { loras: r.settings.loras }, m.model);
  const edit = (m: StoreMedia, prompt: string, history?: PromptSteps) => {
    choices.noteFallback(m, "edit");
    return run({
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
  };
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
    choices.noteFallback(m, "animate");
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
    choices.noteFallback(fresh, "animate");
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
  const motionPrompt = (m: StoreMedia, extra: Partial<AssistantAnimateInputInput>) => {
    choices.noteFallback(m, "animate");
    return animateOne("/animate/prompts", animateBody(m, extra)).then((r) => {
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
  };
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
    const at = (e?: JobrequestUpscaleEngine) => (e?.strength && strength !== 1 ? { strength } : {});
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
  const choices = useItemChoices(),
    local = useModels(),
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
  type Run = (m: StoreMedia, model?: string, how?: "default" | "original" | "picked") => void;

  /**
   * An action that runs an item again on its own model: as it is while that model can run, else a
   * list of the models of its kind that can, under their headings, and greyed when there are none.
   * It lists every runnable model (including the item's own when runnable), then Original Model
   * and Choose… (to run several) after a divider, the row's own label running the item's own model
   * (or the session's remembered Recreate model where it fits).
   * On several items it runs on those that `can`, each on its own model or on the one picked.
   */
  const rerun = (
    m: StoreMedia,
    row: MenuItem,
    run: Run,
    can: (m: StoreMedia) => boolean = (x) => !!x.prompt,
  ): MenuItem => {
    const own = ownOf(m);
    const direct = runsAsIs(m) || choices.hasRecreateModel(m);
    const base: MenuItem = {
      ...row,
      disabled: !can(m),
      several: each((x) => run(x, undefined, "default"), can),
    };
    const available = offered(list(m)).filter((x) => canRun(x) && takes(m, x));
    const others = available.filter((x) => x.id !== m.model);
    if (direct && !others[0]) return { ...base, onSelect: () => run(m, undefined, "default") };
    if (!others[0]) return { ...base, disabled: true };
    const onOwn = each(
      (x) => run(x, undefined, "original"),
      (x) => can(x) && runsAsIs(x),
    );
    const original: MenuItem = {
      label: "Original Model",
      hint: own?.name,
      disabled: !runsAsIs(m),
      divider: true,
      onSelect: () => run(m, undefined, "original"),
      several: (batch) => ({
        ...onOwn(batch),
        hint: batch.items.every((x) => x.model === m.model) ? own?.name : undefined,
      }),
    };
    const rows = byHeading(available, (model) => {
      const on = (x: StoreMedia) => run(x, model.id, "picked");
      return {
        label: model.name,
        onSelect: () => on(m),
        several: each(on, (x) => can(x) && takes(x, model)),
      };
    });
    const ownInRows = available.some((x) => x.id === m.model);
    return {
      ...base,
      ...(direct && { split: true, onSelect: () => run(m, undefined, "default") }),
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
