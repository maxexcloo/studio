// What new work starts with: Settings › Models, the account's over Studio's, and the models its
// Fast and Quality come to, as the server resolves them (tools.defaults, tools.pickClass). An
// uncensored model goes before the standard one of its setting while it is listed; the server sends
// none to an account that may not use them.
import { createMemo } from "solid-js";

import type { StoreAccountWork } from "../api/types.gen";
import { SPEEDS } from "../ui/menu-items";
import { ready } from "./client";
import { type MediaModel, useMediaModels, useModelSpeeds } from "./models";
import { usePreferences, useStudioDefaults } from "./settings";

/** An account's own defaults, or Studio's in their place. */
export type WorkOverrides = Omit<StoreAccountWork, "uncensored">;
/** The default models that also have an uncensored one. */
export const MODEL_KEYS = [
  "imageModel",
  "imageModelFast",
  "imageModelQuality",
  "textModel",
  "videoModel",
  "videoModelFast",
  "videoModelQuality",
] as const;
export type WorkModelKey = (typeof MODEL_KEYS)[number];
/** The setting for the uncensored model that goes before a default. */
export const uncensoredKey = <K extends WorkModelKey>(key: K) => `${key}Uncensored` as const;
const OVERRIDES = [
  "imageCount",
  ...MODEL_KEYS,
  ...MODEL_KEYS.map(uncensoredKey),
  "videoSeconds",
] as const;

/** What a class is asked for: an image, an edit of one, or a video. */
export type ClassKind = "edit" | "image" | "video";
/** Whether a model setting names a class, Fast or Quality, rather than a model. */
export const isClass = (id?: string) => !!id && Object.hasOwn(SPEEDS, id);
/** The setting that chooses a class's model; an edit's is the image one. */
export const classKey = (kind: ClassKind, speed: string) =>
  `${kind === "video" ? "video" : "image"}Model${SPEEDS[speed]}` as
    | "imageModelFast"
    | "imageModelQuality"
    | "videoModelFast"
    | "videoModelQuality";

/** The model a class comes to: the uncensored one `work` chooses for it, then the standard one, while each is listed, else Studio's pick. */
export function classModel(
  list: MediaModel[],
  kind: ClassKind,
  speed: string,
  work: WorkOverrides,
  speeds: Record<string, Record<string, string> | null> = {},
) {
  const able = kind === "edit" ? list.filter((m) => m.caps.edit) : list;
  const find = (id?: string) => able.find((m) => m.id === id);
  const key = classKey(kind, speed);
  return find(work[uncensoredKey(key)]) ?? find(work[key]) ?? find(speeds[kind]?.[speed]);
}

/** What new work of a kind starts on: its uncensored choice while that can run, else the standard one. A class can. */
export function defaultChoice(
  work: WorkOverrides,
  kind: "image" | "video",
  listed: (id: string) => boolean,
) {
  const own = work[`${kind}ModelUncensored`];
  return own && (isClass(own) || listed(own)) ? own : work[`${kind}Model`];
}

/** The defaults as saved, a class still named as one; nothing until both have loaded. */
function useSavedDefaults() {
  const preferences = usePreferences(),
    work = useStudioDefaults();
  return {
    // Merged by its readers, as a query's `select` that reads another query has Solid build its component twice.
    merge: (studio = work.data, own = preferences.data) => {
      const merged = { ...studio };
      for (const key of OVERRIDES) if (own?.[key]) Object.assign(merged, { [key]: own[key] });
      return merged;
    },
    loaded: () => work.isSuccess && preferences.isSuccess,
  };
}

/**
 * Fast and Quality as model pickers offer them, each naming the model it comes to, and the model a
 * setting that may name one comes to. `work` stands in for the account's own defaults, as where an
 * administrator sets Studio's or someone else's. Neither waits for the models.
 */
export function useModelClasses() {
  const saved = useSavedDefaults(),
    models = useMediaModels(),
    speeds = useModelSpeeds();
  const pick = (kind: ClassKind, speed: string, work?: WorkOverrides) =>
    classModel(
      models.loaded(kind === "video" ? "video" : "image"),
      kind,
      speed,
      work ?? (saved.loaded() ? saved.merge() : {}),
      ready(speeds),
    );
  const resolve = (kind: ClassKind, id?: string) =>
    isClass(id) ? pick(kind, id!)?.id : id || undefined;
  return {
    /** A row for each class that has a model, whose ID is the class. */
    rows: (kind: ClassKind, work?: WorkOverrides): MediaModel[] =>
      Object.entries(SPEEDS).flatMap(([speed, name]) => {
        const m = pick(kind, speed, work);
        return m ? [{ ...m, id: speed, name: `${name} · ${m.name}`, comesTo: m.id }] : [];
      }),
    /** The model an ID names, itself unless it is a class's; none for a class without one. */
    resolve,
    /** `resolve`, a class without a model giving way to the other, as new images do (tools.startModel). */
    start: (kind: ClassKind, id?: string) =>
      (isClass(id) ? [id, ...Object.keys(SPEEDS)] : [id])
        .map((speed) => resolve(kind, speed))
        .find(Boolean),
  };
}

/** The defaults new work starts with: the account's own choices over Studio's, uncensored ones first, a class as its model. Images start on Fast until one is chosen. */
export function useWorkDefaults() {
  const saved = useSavedDefaults(),
    models = useMediaModels(),
    classes = useModelClasses();
  const data = createMemo(() => {
    const merged = saved.merge();
    // Until the models load, a choice is taken to be among them.
    const choice = (kind: "image" | "video") =>
      defaultChoice(
        merged,
        kind,
        (id) => !models.settled() || models.loaded(kind).some((m) => m.id === id),
      );
    const imageChoice = choice("image") || "fast";
    return {
      ...merged,
      /** The image default as chosen, a class still named as one. */
      imageChoice,
      imageModel: classes.start("image", imageChoice),
      videoModel: classes.resolve("video", choice("video")),
    };
  });
  return {
    get data() {
      return data();
    },
    get isSuccess() {
      return saved.loaded();
    },
  };
}
