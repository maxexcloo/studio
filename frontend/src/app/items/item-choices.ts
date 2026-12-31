// What an item's Recreate, Edit and Animate menus act with, which the composer's upscale shares.
import { createSignal } from "solid-js";

import type { StoreLoRA, StoreMedia } from "../../api/types.gen";
import { canRun, firstReady } from "../../data/models/models";
import { onAccountReset } from "../../lib/saved/account-reset";
import { useMe, usePreferences, useSavePreferences } from "../../queries/account/settings";
import {
  type MediaModel,
  offered,
  useCloudModels,
  useMediaModels,
  useModelName,
  useModels,
  useUpscalers,
} from "../../queries/models/models";
import { type ClassKind, useModelClasses, useWorkDefaults } from "../../queries/models/work";
import { SPEEDS } from "../../ui/menus/menu-items";
import { toast } from "../../ui/notices/toast";
import { automaticEditor, automaticVideo, canAnimate, canRecreate, modelRow } from "./item-models";
import { sizeKey, sizeOf, videoFits } from "./upscale-sizes";

/** The count picked in an item's Recreate menu, which lasts the session. */
const [counts, setCounts] = createSignal<Readonly<Record<number, number>>>({});

/** The menus whose picked model carries to the next item for the session. */
export type Menu = "animate" | "edit" | "recreate";
/** The menus whose picked LoRAs carry to the next item on the same model for the session. */
export type LoraMenu = "animate" | "edit";

/** The model (or speed class) last picked in each menu during this session, without changing saved defaults. */
const [pickedModels, setPickedModels] = createSignal<Partial<Record<Menu, string>>>({});
/** The LoRAs last picked for each `(menu, model)` pair during this session. */
const [pickedLoras, setPickedLoras] = createSignal<Readonly<Record<string, StoreLoRA[]>>>({});

onAccountReset(() => {
  setCounts({});
  setPickedModels({});
  setPickedLoras({});
});

/**
 * The models, LoRAs and count an item's menus act with, kept for the session, and the length,
 * modifiers and upscaler, which their setters keep on the account. A picked model carries from one
 * item to the next for each menu until cleared with Use Default or replaced; an item that model
 * can't take falls back to its default for that item alone while the memory stays.
 */
export function useItemChoices() {
  const work = useWorkDefaults(),
    me = useMe(),
    preferences = usePreferences(),
    save = useSavePreferences(),
    local = useModels(),
    cloud = useCloudModels(),
    models = useMediaModels(),
    modelName = useModelName(),
    classes = useModelClasses(),
    upscalers = useUpscalers();
  const editors = () => models.loaded("image").filter((m) => !!m.caps.edit);
  const family = (m: StoreMedia) => local.data?.find((x) => x.id === m.model)?.familyName;
  /** The model a choice names in a list; `kind` where it may name Fast or Quality. */
  const saved = (id: string | undefined, list: MediaModel[], kind?: ClassKind, picked = false) => {
    const named = kind ? classes.resolve(kind, id) : id;
    const found = list.find((m) => m.id === named);
    return found && (!picked || (canRun(found) && !found.disabled && !found.unreviewed))
      ? found
      : undefined;
  };
  const animateModels = (m: StoreMedia) => models.loaded("video").filter((x) => canAnimate(m, x));
  const usualEditor = (m: StoreMedia) =>
    saved(preferences.data?.editModel, editors(), "edit") ?? automaticEditor(editors(), family(m));
  const editModel = (m: StoreMedia) =>
    (saved(pickedModels().edit, editors(), "edit", true) ?? usualEditor(m))?.id;
  const usualVideo = () =>
    work.isSuccess && !work.data.videoAutomatic ? work.data.videoModel : undefined;
  const defaultVideo = (m: StoreMedia) => {
    const list = animateModels(m);
    return saved(usualVideo(), list) ?? automaticVideo(list, m.model);
  };
  const videoModel = (m: StoreMedia) => {
    const list = animateModels(m);
    return (saved(pickedModels().animate, list, "video", true) ?? defaultVideo(m))?.id;
  };
  /** The video models that change a clip. */
  const clipEditors = () => offered(models.loaded("video")).filter((x) => !!x.caps.videoClips);
  // Its own where it takes a clip, else the Animate menu's, else the first ready one.
  const usualClipEditor = (m: StoreMedia) => {
    const takers = clipEditors();
    return saved(m.model, takers) ?? saved(videoModel(m), takers) ?? firstReady(takers);
  };
  const clipModel = (m: StoreMedia) =>
    (saved(pickedModels().edit, clipEditors(), undefined, true) ?? usualClipEditor(m))?.id;
  /** The runnable models of `m`'s kind that can recreate it. */
  const recreateModels = (m: StoreMedia) => {
    const list = models.loaded(m.kind as "image" | "video" | "audio");
    const own = list.find((x) => x.id === m.model);
    return list.filter((x) => canRecreate(m, x, own));
  };
  const recreateModel = (m: StoreMedia) =>
    saved(pickedModels().recreate, recreateModels(m), undefined, true)?.id ??
    (m.model || undefined);
  const runsOn = (m: StoreMedia, menu: Menu) =>
    menu === "animate"
      ? videoModel(m)
      : menu === "edit"
        ? m.kind === "video"
          ? clipModel(m)
          : editModel(m)
        : recreateModel(m);
  const defaultRunsOn = (m: StoreMedia, menu: Menu) =>
    menu === "animate"
      ? defaultVideo(m)?.id
      : menu === "edit"
        ? m.kind === "video"
          ? usualClipEditor(m)?.id
          : usualEditor(m)?.id
        : m.model || undefined;
  const matchedPicked = (m: StoreMedia, menu: Menu) => {
    const picked = pickedModels()[menu];
    if (!picked) return undefined;
    if (menu === "animate") return saved(picked, animateModels(m), "video", true);
    if (menu === "edit")
      return m.kind === "video"
        ? saved(picked, clipEditors(), undefined, true)
        : saved(picked, editors(), "edit", true);
    return saved(picked, recreateModels(m), undefined, true);
  };
  /** True when a session model is remembered for `menu` but cannot take `m`, so `m` uses its default. */
  const fellBack = (m: StoreMedia, menu: Menu) => {
    if (!pickedModels()[menu]) return false;
    const kind =
      menu === "animate"
        ? "video"
        : menu === "edit"
          ? m.kind === "video"
            ? "video"
            : "image"
          : (m.kind as "image" | "video" | "audio");
    if (!models.loaded(kind).length && !local.isSuccess && !cloud.isSuccess) return false;
    return !matchedPicked(m, menu);
  };
  const pickedModelName = (menu: Menu) => {
    const id = pickedModels()[menu];
    if (!id) return undefined;
    return SPEEDS[id] ?? (modelName(id) || id);
  };
  const fallbackNote = (m: StoreMedia, menu: Menu) => {
    if (!fellBack(m, menu)) return undefined;
    const to = runsOn(m, menu);
    const toName = to ? modelName(to) : undefined;
    if (!toName) return undefined;
    const fromName = pickedModelName(menu);
    return fromName
      ? `Using ${toName} — ${fromName} can't take this ${m.kind}.`
      : `Using ${toName} for this ${m.kind}.`;
  };
  /** Whether an edit runs with the source's LoRAs: on a picture editor of its family, or a clip's own model. */
  const carried = (m: StoreMedia, model: MediaModel) =>
    m.kind === "video" ? model.id === m.model : model.family === family(m);
  /** The LoRAs the menu's next run takes, none for a model or an account that has none. */
  const loras = (m: StoreMedia, menu: LoraMenu): StoreLoRA[] | undefined => {
    const kind = menu === "edit" && m.kind === "image" ? "image" : "video";
    const model = saved(runsOn(m, menu), models.loaded(kind));
    if (!model?.caps.loras || me.data?.access.features?.loras === false) return undefined;
    const picked = pickedLoras()[`${menu}:${model.id}`];
    if (picked !== undefined) return picked;
    return menu === "edit" && carried(m, model) ? (m.settings.loras ?? []) : [];
  };
  const ownPreference = (m: StoreMedia, menu: Menu) =>
    menu === "animate"
      ? preferences.data?.videoModel
      : menu === "edit" && m.kind === "image"
        ? preferences.data?.editModel
        : undefined;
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
    recreateModel,
    recreateModels,
    runsOn,
    fellBack,
    pickedModel: (menu: Menu) => pickedModels()[menu],
    pickedModelName,
    fallbackNote,
    /** Tells the user which default model is running when a remembered session model can't take an item. */
    noteFallback: (items: StoreMedia | StoreMedia[], menu: Menu) => {
      const list = Array.isArray(items) ? items : [items];
      for (const m of list) {
        const note = fallbackNote(m, menu);
        if (note) return void toast(note);
      }
    },
    /** Whether a remembered Recreate model can run `m` even if `m`'s own model cannot. */
    hasRecreateModel: (m: StoreMedia) => !!matchedPicked(m, "recreate"),
    loras,
    /** The LoRAs picked for the menu's next run, none where it still has what it starts with. */
    pickedLoras: (m: StoreMedia, menu: LoraMenu) => {
      const model = runsOn(m, menu);
      return model && pickedLoras()[`${menu}:${model}`] !== undefined ? loras(m, menu) : undefined;
    },
    /** Whether an edit's LoRAs start with the source's. */
    carries: (m: StoreMedia) => {
      const model = saved(runsOn(m, "edit"), models.loaded(m.kind === "video" ? "video" : "image"));
      return !!model && carried(m, model);
    },
    /** The account's own Edit model, empty on Automatic. */
    editChoice: () => saved(preferences.data?.editModel, editors(), "edit")?.id ?? "",
    /**
     * The row a menu's Model ticks among its models and `classes`: what the items run on, picked for
     * the session or not, and none where they run on different models.
     */
    modelRow: (items: StoreMedia[], menu: Menu, classes: MediaModel[]) => {
      const [id, other] = new Set(items.map((m) => runsOn(m, menu)));
      const [m] = items;
      if (!m || !id || other) return undefined;
      const picked = pickedModels()[menu];
      const named =
        picked && !items.some((x) => fellBack(x, menu)) ? picked : ownPreference(m, menu);
      return modelRow(classes, id, named);
    },
    /** The label of the default model `Use Default` returns to, where all items share one. */
    defaultModelLabel: (items: StoreMedia[], menu: Menu, classes: MediaModel[]) => {
      const [id, other] = new Set(items.map((m) => defaultRunsOn(m, menu)));
      const [m] = items;
      if (!m || !id || other) return undefined;
      const row = modelRow(classes, id, ownPreference(m, menu));
      return classes.find((c) => c.id === row)?.name ?? (modelName(row) || undefined);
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
    setModel: (menu: Menu, model: string) => setPickedModels((all) => ({ ...all, [menu]: model })),
    clearModel: (menu: Menu) => setPickedModels(({ [menu]: _cleared, ...rest }) => rest),
    setLoras: (menu: LoraMenu, model: string, list: StoreLoRA[]) =>
      setPickedLoras((all) => ({ ...all, [`${menu}:${model}`]: list })),
    setEngine: (upscaleEngine: string) => save.mutate({ upscaleEngine }),
    setLength: (videoSeconds: number) => save.mutate({ videoSeconds }),
    setModifiers: (modifiers: string[]) => save.mutate({ modifiers }),
    setSize: (upscaleSize: string) => save.mutate({ upscaleSize }),
    /** Full strength is the default, so choosing it keeps none. */
    setStrength: (strength: number) =>
      save.mutate({ upscaleStrength: strength === 1 ? null : strength }),
  };
}
