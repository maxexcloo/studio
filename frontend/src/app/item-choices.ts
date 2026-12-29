import { createSignal } from "solid-js";

import type { StoreLoRA, StoreMedia } from "../api/types.gen";
import { firstReady } from "../data/models";
// What an item's Recreate, Edit and Animate menus act with, which the composer's upscale shares.
import { onAccountReset } from "../lib/account-reset";
import { useUpscalers } from "../queries/edits";
import { type MediaModel, offered, useMediaModels, useModels } from "../queries/models";
import { useMe, usePreferences, useSavePreferences } from "../queries/settings";
import { type ClassKind, useModelClasses, useWorkDefaults } from "../queries/work";
import { automaticEditor, automaticVideo } from "./item-models";
import { sizeKey, sizeOf, videoFits } from "./upscale-sizes";

/** The count picked in an item's Recreate menu, which lasts the session. */
const [counts, setCounts] = createSignal<Readonly<Record<number, number>>>({});

/** The menus that make a change on a model and LoRAs chosen above it. */
export type Menu = "animate" | "edit";
/** What was picked in an item's Edit and Animate menus, which lasts the session; LoRAs are for the model they were picked on. */
type Picked = { model?: string; loras?: { model: string; list: StoreLoRA[] } };
const [picks, setPicks] = createSignal<Readonly<Record<string, Picked>>>({});
onAccountReset(() => {
  setCounts({});
  setPicks({});
});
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
