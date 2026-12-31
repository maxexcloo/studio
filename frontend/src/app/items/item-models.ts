import type { StoreMedia } from "../../api/types.gen";
import { canRun, firstReady } from "../../data/models/models";
import type { MediaModel } from "../../queries/models/models";

/**
 * The editor an edit runs on when none is chosen: one of the source's family, where its LoRAs carry
 * over, else the first ready.
 */
export const automaticEditor = (editors: MediaModel[], family: string | undefined) =>
  firstReady(editors.filter((x) => family && x.family === family)) ?? firstReady(editors);

/**
 * The video model an item animates on when none is chosen: a clip continues on its own while that
 * can run, else the first ready. A cloud model runs only when a person picks it.
 */
export const automaticVideo = (list: MediaModel[], model: string) =>
  list.find((x) => x.id === model && !x.cloud && canRun(x)) ?? firstReady(list);

/** Whether a video model can animate `m`: an image needs a start frame or reference, a clip any. */
export const canAnimate = (m: StoreMedia, { caps }: Pick<MediaModel, "caps">) =>
  m.kind === "video" || !!caps.startFrame || !!caps.videoReferences;

/** Whether a model takes the pictures, clips and voices an item was made from, which every run of it keeps. */
export function takesSource(m: StoreMedia, { id, caps }: Pick<MediaModel, "id" | "caps">) {
  const refs = m.settings.references ?? [];
  if (!refs.length || id === m.model) return true;
  if (m.kind === "audio") return refs.length <= (caps.audioReferences ?? 0);
  if (m.kind === "image") return !!caps.edit && refs.length <= (caps.references ?? refs.length);
  const count = (...roles: string[]) => refs.filter((r) => roles.includes(r.role)).length;
  const frames = count("", "start", "end"),
    media = count("reference", "video", "audio");
  return (
    (!count("", "start") || !!caps.startFrame) &&
    (!count("end") || !!caps.endFrame) &&
    count("reference") <= (caps.videoReferences ?? 0) &&
    count("video") <= (caps.videoClips ?? 0) &&
    count("audio") <= (caps.videoSounds ?? 0) &&
    (!count("song") || !!caps.song) &&
    (!frames || !media || !!caps.keyframesWithRefs)
  );
}

/** Whether `model` can recreate `m`: runnable, takes its source, and for audio matches speech/music. */
export const canRecreate = (m: StoreMedia, model: MediaModel, own?: MediaModel) =>
  canRun(model) &&
  takesSource(m, model) &&
  (m.kind !== "audio" || (!!own && model.caps.audioKind === own.caps.audioKind));

/**
 * The row of a Model menu that stands for the model an item runs on, `id`: the class or model
 * `named` by whoever chose it, else Fast or Quality where that is what one comes to, else its own.
 */
export const modelRow = (classes: MediaModel[], id: string, named: string | undefined) => {
  if (named === id) return id;
  const same = classes.filter((c) => c.comesTo === id);
  return (same.find((c) => c.id === named) ?? same[0])?.id ?? id;
};
