// The composer's settings on this device. Only what the user changed is kept: everything else is
// the model's Library default, or Radiance's own when the Library sets none, so the request omits
// it and the model decides.
import type { JSONValue } from "studio-web/types";

import type { JobBody } from "@/data/compose";
import type { Kind, Profile } from "@/data/models";

import { referenceRole, referenceSlots, type VideoMode } from "./references";
import { createStore } from "./store";

export type { Kind };
export type Lora = { name: string; strength: number };

/** Radiance generation fields the composer offers. */
export type Settings = {
  background: "auto" | "transparent";
  guidance_scale: number;
  loras: Lora[];
  n: number;
  negative_prompt: string;
  num_inference_steps: number;
  quality: string;
  /** Gallery image IDs; Studio's queue turns them into Radiance's images or input_reference. */
  referenceIds: number[];
  sampler: string;
  seconds: number;
  seed: number;
  size: string;
};

/** What a comparison varies, through the Compare plugin; models also run without it. */
export type Axis = "model" | "prompt" | "seed" | "size" | "strength";

export type Compose = {
  /** What a comparison varies; null runs the prompt once. */
  axis: Axis | null;
  /** Extra models the same prompt also runs on. */
  compare: string[];
  kind: Kind;
  /** The chosen model; empty until the user picks one, which shows the first ready model. */
  model: string;
  preset: string | null;
  prompt: string;
  settings: Partial<Settings>;
  /** Whether a video model that takes both reads its references as frames or as references. */
  videoMode: VideoMode;
};

const store = createStore<Compose>({
  axis: null,
  compare: [],
  kind: "image",
  model: "",
  preset: null,
  prompt: "",
  settings: {},
  videoMode: "frames",
});

export const useCompose = store.useValue;
/** The whole composer, to put back with `restoreCompose`, such as for Undo. */
export const snapshotCompose = store.get;
export const restoreCompose = store.set;
const update = (change: Partial<Compose>) => store.set({ ...store.get(), ...change });

/** Sets fields; `undefined` returns a field to the model's default. */
export function setSettings(change: Partial<Record<keyof Settings, unknown>>) {
  const settings: Record<string, unknown> = { ...store.get().settings };
  for (const [key, value] of Object.entries(change)) {
    if (value === undefined) delete settings[key];
    else settings[key] = value;
  }
  update({ preset: null, settings: settings as Partial<Settings> });
}

export const setPrompt = (prompt: string) => update({ prompt });
export const clearPrompt = () => update({ prompt: "" });

/** The model shown: the chosen one, else the first ready model of the kind. */
export function profileFor(state: Compose, profiles: Profile[]) {
  const kind = profiles.filter((profile) => profile.kind === state.kind);
  return (
    kind.find((profile) => profile.id === state.model) ??
    kind.find((profile) => profile.tone === "ok") ??
    kind[0]
  );
}

/**
 * Switches model, keeping the prompt and what the new model also takes. LoRAs stay until the new
 * model's list arrives; the composer then drops those it doesn't offer (`keepLoras`).
 */
export function setModel(profile: Profile) {
  const { settings } = store.get();
  const { referenceIds = [], sampler, ...rest } = settings;
  update({
    compare: store.get().compare.filter((id) => id !== profile.id),
    kind: profile.kind,
    model: profile.id,
    preset: null,
    settings: {
      ...rest,
      ...(sampler && profile.samplers.includes(sampler) ? { sampler } : {}),
      referenceIds: referenceIds.slice(0, referenceSlots(store.get().videoMode, profile)),
    },
  });
}

/** Frames or references, for a video model that takes both; extra references are dropped. */
export function setVideoMode(videoMode: VideoMode, profile: Profile) {
  const ids = store.get().settings.referenceIds ?? [];
  update({ videoMode });
  setSettings({ referenceIds: ids.slice(0, referenceSlots(videoMode, profile)) });
}

/** Image or video: the first ready model of that kind takes over. */
export const setKind = (kind: Kind) =>
  update({ axis: null, compare: [], kind, model: "", preset: null, settings: {} });

export const setAxis = (axis: Axis | null) =>
  update({ axis, ...(axis === "model" ? {} : { compare: [] }) });

export function toggleCompare(id: string) {
  const { compare } = store.get();
  update({
    axis: "model",
    compare: compare.includes(id) ? compare.filter((each) => each !== id) : [...compare, id],
  });
}

export function toggleLora(name: string) {
  const loras = store.get().settings.loras ?? [];
  setSettings({
    loras: loras.some((lora) => lora.name === name)
      ? loras.filter((lora) => lora.name !== name)
      : [...loras, { name, strength: 0.8 }],
  });
}

export const setLoras = (loras: Lora[]) => setSettings({ loras });

/** Drops the chosen LoRAs a model doesn't offer and returns their names, keeping any preset. */
export function keepLoras(offered: string[]) {
  const { preset, settings } = store.get();
  const chosen = settings.loras ?? [];
  const removed = chosen.filter((lora) => !offered.includes(lora.name)).map((lora) => lora.name);
  if (removed.length)
    update({
      preset,
      settings: { ...settings, loras: chosen.filter((lora) => offered.includes(lora.name)) },
    });
  return removed;
}

export function addReference(id: number, slots: number) {
  const ids = store.get().settings.referenceIds ?? [];
  if (ids.length < slots && !ids.includes(id)) setSettings({ referenceIds: [...ids, id] });
}

/** The first reference leads: an edit works on it, and a video starts from it. */
export function leadReference(id: number) {
  const ids = store.get().settings.referenceIds ?? [];
  setSettings({ referenceIds: [id, ...ids.filter((each) => each !== id)] });
}

export const removeReference = (id: number) =>
  setSettings({
    referenceIds: (store.get().settings.referenceIds ?? []).filter((each) => each !== id),
  });

/**
 * A Library preset: its model and the fields it holds. A preset saved with parts sets only those and
 * keeps the rest; one without replaces every setting, as presets saved before parts did.
 */
export function applyPreset(id: string, data: JSONValue) {
  const {
    model,
    parts,
    prompt,
    family: _family,
    ...fields
  } = (data ?? {}) as Record<string, JSONValue>;
  const current = store.get();
  const partial = Array.isArray(parts);
  update({
    model: typeof model === "string" ? model : current.model,
    preset: id,
    prompt: typeof prompt === "string" ? prompt : current.prompt,
    settings: (partial ? { ...current.settings, ...fields } : fields) as Partial<Settings>,
  });
}

export const resetSettings = () => update({ axis: null, compare: [], preset: null, settings: {} });

/** The value a field has now: the user's change, else the model's Library default. */
export function valueOf<K extends keyof Settings>(
  state: Compose,
  profile: Profile | undefined,
  key: K,
) {
  return (state.settings[key] ?? profile?.defaults[key]) as Settings[K] | undefined;
}

/** The cloud plugin's request: prompt, size and quality, and a clip's duration. */
function cloudBody(state: Compose, profile: Profile): JobBody {
  const { quality, seconds, size } = state.settings;
  return {
    kind: `cloud.${profile.kind}`,
    model: profile.id,
    request: {
      prompt: state.prompt,
      ...(size ? { size } : {}),
      ...(quality ? { quality } : {}),
      ...(profile.kind === "video" && seconds ? { duration: seconds } : {}),
    },
  };
}

/** The job a submit sends for one model: the prompt, its defaults and the user's changes. */
export function jobBody(state: Compose, profile: Profile): JobBody {
  if (profile.cloud) return cloudBody(state, profile);
  const request: Record<string, JSONValue> = { ...profile.defaults, ...state.settings };
  // Radiance makes one clip a request and takes no image-only fields for video.
  if (profile.kind === "video")
    for (const key of ["n", "quality", "background"]) delete request[key];
  else delete request.seconds;
  if (Array.isArray(request.loras) && request.loras.length === 0) delete request.loras;
  const ids = Array.isArray(request.referenceIds) ? request.referenceIds : [];
  if (ids.length === 0) delete request.referenceIds;
  // A video's references say which part each plays; an image's are plain edit pictures.
  else if (profile.kind === "video")
    request.referenceIds = ids.map((id, index) => ({
      id,
      role: referenceRole(state.videoMode, profile, index),
    }));
  return { kind: profile.kind, model: profile.id, request: { ...request, prompt: state.prompt } };
}

/** The jobs a submit sends: one per model when comparing. */
export function jobBodies(state: Compose, profiles: Profile[]) {
  const main = profileFor(state, profiles);
  if (!main) return [];
  const others =
    state.axis === "model" ? profiles.filter((profile) => state.compare.includes(profile.id)) : [];
  return [main, ...others].map((profile) => jobBody(state, profile));
}
