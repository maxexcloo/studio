// What new work starts with: the server resolves each model (tools.ResolveModel) and `/api/models`
// carries what an unnamed image, edit and video come to, and Fast and Quality, for this account. Only
// the counts and lengths are merged here, the account's over Studio's.
import { createMemo } from "solid-js";

import type { StoreAccountWork } from "../../api/types.gen";
import { SPEEDS } from "../../ui/menus/menu-items";
import { usePreferences, useStudioDefaults } from "../account/settings";
import { ready } from "../client/client";
import { type MediaModel, useMediaModels, useModelDefaults, useModelSpeeds } from "./models";

/** An account's own defaults. */
export type WorkOverrides = Omit<StoreAccountWork, "uncensored">;

/** What a class is asked for: an image, an edit of one, or a video. */
export type ClassKind = "edit" | "image" | "video";
/** Whether a model setting names a class, Fast or Quality, rather than a model. */
export const isClass = (id?: string) => !!id && Object.hasOwn(SPEEDS, id);

/** The model a class comes to while it is listed and can do the work. */
export function classModel(
  list: MediaModel[],
  kind: ClassKind,
  speed: string,
  speeds: Record<string, Record<string, string> | null> = {},
) {
  const m = list.find((x) => x.id === speeds[kind]?.[speed]);
  return kind === "edit" && !m?.caps.edit ? undefined : m;
}

/**
 * Fast and Quality as model pickers offer them, each naming the model it comes to, and the model a
 * setting that may name one comes to. Neither waits for the models.
 */
export function useModelClasses() {
  const models = useMediaModels(),
    speeds = useModelSpeeds();
  const pick = (kind: ClassKind, speed: string) =>
    classModel(models.loaded(kind === "video" ? "video" : "image"), kind, speed, ready(speeds));
  const resolve = (kind: ClassKind, id?: string) =>
    isClass(id) ? pick(kind, id!)?.id : id || undefined;
  return {
    /** A row for each class that has a model, whose ID is the class. */
    rows: (kind: ClassKind): MediaModel[] =>
      Object.entries(SPEEDS).flatMap(([speed, name]) => {
        const m = pick(kind, speed);
        return m ? [{ ...m, id: speed, name: `${name} · ${m.name}`, comesTo: m.id }] : [];
      }),
    /** The model an ID names, itself unless it is a class's; none for a class without one. */
    resolve,
    /** `resolve`, a class without a model giving way to the other, as new images do. */
    start: (kind: ClassKind, id?: string) =>
      (isClass(id) ? [id, ...Object.keys(SPEEDS)] : [id])
        .map((speed) => resolve(kind, speed))
        .find(Boolean),
  };
}

/** The defaults new work starts with: the models the server resolves for the account, and its counts and lengths over Studio's. */
export function useWorkDefaults() {
  const preferences = usePreferences(),
    studio = useStudioDefaults(),
    defaults = useModelDefaults(),
    classes = useModelClasses();
  const data = createMemo(() => {
    const own = preferences.data;
    const comes = ready(defaults) ?? {};
    const image = own?.imageModel || "fast";
    // The account's own shows as soon as it is picked; what may stand in for it is the server's to say.
    const start = (kind: "image" | "video", chosen?: string) =>
      isClass(chosen)
        ? classes.start(kind, chosen)
        : (!own?.preferUncensored && chosen) || comes[kind]?.model;
    return {
      imageCount: own?.imageCount || studio.data?.imageCount,
      videoSeconds: own?.videoSeconds || studio.data?.videoSeconds || 0,
      /** The image default as chosen, a class still named as one. */
      imageChoice: isClass(image) ? image : start("image", image),
      imageModel: start("image", image),
      videoModel: start("video", own?.videoModel),
      /** Whether nobody chose the video model, so work on an item may take one that suits it better. */
      videoAutomatic: !own?.videoModel && comes.video?.reason === "ready",
    };
  });
  return {
    get data() {
      return data();
    },
    get isSuccess() {
      return studio.isSuccess && preferences.isSuccess;
    },
  };
}
