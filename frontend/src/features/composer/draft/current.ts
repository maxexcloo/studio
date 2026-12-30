// The model the draft runs on and what the run asks of it, which the composer's chips read and Generate sends.
import { createContext, createMemo, useContext } from "solid-js";

import { firstReady } from "../../../data/models/models";
import { ready } from "../../../queries/client/client";
import { type MediaModel, useMediaModels } from "../../../queries/models/models";
import {
  type ClassKind,
  isClass,
  useModelClasses,
  useWorkDefaults,
} from "../../../queries/models/work";
import {
  clipSlots,
  draftSize,
  isDraftSize,
  leastSize,
  lengths,
  ownSize,
  slots,
} from "../../models/profile";
import { composer, draft, type Draft } from "./draft";

/** The Studio default video length where the model allows it, else 0 for the model's own. */
export function useStandardLength(current: () => MediaModel | undefined) {
  const work = useWorkDefaults();
  return () => {
    const own = work.data?.videoSeconds ?? 0;
    return current() && lengths(current()!.caps).choices.includes(own) ? own : 0;
  };
}

/** The most images one run makes on a cloud model, each its own request. */
const CLOUD_COUNT = 8;

/**
 * How many images a run makes: the draft's, else the defaults', else one. A cloud model makes one
 * unless the draft asks for more, as each is paid for.
 */
export function useCount() {
  const work = useWorkDefaults();
  const { current } = useCurrent();
  return () =>
    current()?.cloud
      ? Math.min(draft().count || 1, CLOUD_COUNT)
      : draft().count || work.data?.imageCount || 1;
}

/** The models for the current output and the one the run uses; without `wait`, from what has loaded so far, never failing as they do. */
export function readCurrent(wait = true) {
  const models = useMediaModels();
  const work = useWorkDefaults(),
    classes = useModelClasses();
  // What the run is asked for: the draft's model or class, else an image's default, which is Fast
  // until Settings chooses another.
  const choice = () =>
    draft().model || (composer.kind === "image" ? defaults()?.imageChoice : undefined);
  // An image class with a picture to work from is one that edits: Quality's where Fast has none.
  const classKind = (pictured = draft().references.some(Boolean)): ClassKind =>
    composer.kind === "video" ? "video" : pictured ? "edit" : "image";
  const comesTo = (kind: ClassKind) =>
    kind === "video"
      ? classes.resolve(kind, choice())
      : (classes.start(kind, choice()) ?? classes.start("image", choice()));
  // The draft's own model; Fast and Quality are the one each comes to.
  const asked = () => (composer.kind === "audio" ? draft().model : comesTo(classKind()));
  const list = createMemo(() => models[wait ? "list" : "loaded"](composer.kind));
  const defaults = () => (wait ? work.data : ready(work));
  // Studio's default model for the output; audio has none.
  const defaultModel = () =>
    ({ image: defaults()?.imageModel, video: defaults()?.videoModel, audio: undefined })[
      composer.kind
    ];
  // The model picked, else Studio's default for the output, else the first ready.
  const picked = createMemo(() => {
    const chosen = defaultModel();
    return (
      list().find((p) => p.id === asked()) ??
      list().find((p) => p.id === chosen) ??
      firstReady(list())
    );
  });
  const current = picked;
  // The model asked for, by the draft or Studio's default, when Radiance has no such card to run.
  const missing = () => {
    const wanted = asked() || defaultModel();
    return wanted && picked() && picked()!.id !== wanted ? wanted : "";
  };
  /** Whether `current` can be read without waiting, as another query's options must. */
  const settled = () => models.settled() && work.isSuccess;
  // Fast, the class, drafts at about 1K; a model picked by name starts at its own size. A comparison
  // of models runs each at its own.
  const drafting = () => {
    const axis = draft().compare?.axis;
    return (
      composer.kind === "image" &&
      choice() === "fast" &&
      current()?.caps.speed === "fast" &&
      !current()!.cloud &&
      axis !== "model" &&
      axis !== "matrix"
    );
  };
  /** Draft, a Fast model at about 1K, or Quality, a Quality one; empty for neither. */
  const mode = (): "" | "draft" | "quality" => {
    const p = current();
    if (composer.kind !== "image" || !p || p.cloud) return "";
    if (p.caps.speed !== "fast") return "quality";
    const [w = 0, h = 0] = leastSize(draft().size, p.caps).split("x").map(Number);
    const pixels = w * h || (drafting() ? 0 : (ownSize(p.caps)?.pixels ?? 0));
    return isDraftSize(pixels, p.caps) ? "draft" : "";
  };
  /** The size the run is sent: the draft's, else a draft's own unless it edits a picture, whose shape it keeps. */
  const size = () => {
    const d = draft(),
      caps = current()?.caps;
    if (d.size || !caps || !drafting()) return leastSize(d.size, caps);
    if (d.references.slice(0, slots(caps).length).some(Boolean)) return "";
    const { w, h } = draftSize(caps);
    return `${w}x${h}`;
  };
  /** The model the run would use given a picture: `current`, unless its class moves to one that edits. */
  const editor = () => {
    const p = current();
    if (composer.kind !== "image" || !isClass(choice()) || p?.caps.references) return p;
    return list().find((m) => m.id === comesTo("edit")) ?? p;
  };
  return { list, current, missing, settled, drafting, mode, size, editor, classKind };
}

/** One reading of `readCurrent` for the whole composer, which its chips share. */
export const CurrentModel = createContext<ReturnType<typeof readCurrent> | null>(null);
export const useCurrent = () => useContext(CurrentModel) ?? readCurrent();

/** Whether the draft's model takes a reference of any kind: the References chip shows, and Reference in Composer runs, only then. */
export function useTakesReferences() {
  const { editor } = useCurrent();
  return () => {
    const caps = editor()?.caps ?? { kind: composer.kind };
    const mode = draft().videoMode;
    return (
      slots(caps, mode).length > 0 || Object.values(clipSlots(caps, mode)).some((m) => m.length)
    );
  };
}

/** Whether the draft edits its reference picture. */
export const editing = (d: Draft, p: MediaModel | undefined) =>
  p?.caps.kind !== "video" && !!d.references.length && !!p?.caps.edit;
