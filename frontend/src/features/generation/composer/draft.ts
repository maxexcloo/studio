import { useSyncExternalStore } from "react";
import type { Kind, Profile } from "studio-web";
// The composer's drafts: one whole draft per output (image and video), remembered per account in
// this browser. Components select the parts they show, so typing the prompt renders only the
// prompt and what reads it, never the chips or media.
import type { JSONValue } from "studio-web/types";

/** Radiance request fields the composer sets; anything unset is the model's default. */
export type Settings = {
  background: "transparent";
  guidance_scale: number;
  n: number;
  negative_prompt: string;
  num_inference_steps: number;
  quality: string;
  sampler: string;
  /** A video's length; Radiance reads it as text. */
  seconds: number;
  seed: number;
  /** Studio queues a 2× upscale of each image the run makes. */
  upscaleAfter: boolean;
  /** "WIDTHxHEIGHT". */
  size: string;
};

/** A LoRA in the stack. Its trigger words join the prompt only as the run is sent. */
export type Lora = {
  name: string;
  strength: number;
  enabled: boolean;
  /** Every trigger word (true), none (false) or the chosen ones. */
  triggers: boolean | string[];
};

/** The part a reference plays: an image's picture, or a video's start, end or reference picture. */
export type ReferenceRole = "end" | "reference" | "start";
export type Reference = { id: number; role: ReferenceRole };

/** What a comparison varies, with the choices for each axis kept while it is set up. */
export type CompareAxis = "lora" | "model" | "prompt" | "seed" | "size";
export type CompareSetup = {
  axis: CompareAxis;
  models: string[];
  seeds: number;
  sizes: string[];
  loras: { name: string; strengths: number[] }[];
  /** LoRA runs include one without the chosen LoRAs, and with several, every mix of them. */
  without: boolean;
  mix: boolean;
};

export type Draft = {
  kind: Kind;
  /** The chosen model; empty follows Studio's default for the output. */
  model: string;
  prompt: string;
  settings: Partial<Settings>;
  loras: Lora[];
  references: Reference[];
  /** A video model that takes both reads its references as frames or as reference pictures. */
  videoMode: "frames" | "references";
  compare: CompareSetup | null;
  /** The saved preset the draft started from, until it is cleared. */
  preset: { id: string; name: string } | null;
  /** The result this run makes a version of (POST /api/jobs `parentId`). */
  parentId?: number;
  /** What the run does to that result (POST /api/jobs `action`), such as edit or animate. */
  action?: string;
  /**
   * The mask painted over reference `id` as a PNG data URL, white where an inpainting model
   * repaints. It applies while that picture is the first reference.
   */
  mask?: { id: number; data: string };
};

export const emptyDraft = (kind: Kind): Draft => ({
  compare: null,
  kind,
  loras: [],
  model: "",
  preset: null,
  prompt: "",
  references: [],
  settings: {},
  videoMode: "frames",
});

type State = { kind: Kind; drafts: Record<Kind, Draft> };

const unloaded = { image: emptyDraft("image"), video: emptyDraft("video") };
let state: State = { drafts: unloaded, kind: "image" };
const listeners = new Set<() => void>();
let storageKey = "";
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function save() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (storageKey) localStorage.setItem(storageKey, JSON.stringify(state.drafts));
}

function set(next: State) {
  state = next;
  for (const listener of listeners) listener();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 120);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/**
 * Loads this account's remembered drafts over empty ones, keeping a draft another page staged
 * before the composer first loaded; saving flushes on `pagehide`.
 */
export function loadDrafts(key: string) {
  if (key === storageKey) return;
  if (saveTimer) save();
  const staged = (kind: Kind) => !storageKey && state.drafts[kind] !== unloaded[kind];
  const saved: Partial<Record<Kind, Partial<Draft>>> = JSON.parse(
    localStorage.getItem(key) || "{}",
  );
  const restore = (kind: Kind): Draft =>
    staged(kind) ? state.drafts[kind] : { ...emptyDraft(kind), ...saved[kind], kind };
  const drafts = { image: restore("image"), video: restore("video") };
  const keep = staged("image") || staged("video");
  storageKey = key;
  if (keep) set({ drafts, kind: state.kind });
  else {
    state = { drafts, kind: state.kind };
    for (const listener of listeners) listener();
  }
}
if (typeof window !== "undefined") window.addEventListener("pagehide", () => saveTimer && save());

/** The draft as it is now, for actions rather than rendering. */
export const getDraft = () => state.drafts[state.kind];
export const draftFor = (kind: Kind) => state.drafts[kind];

/** A part of the draft; the caller renders only when that part changes. */
export function useDraft<T>(select: (draft: Draft) => T): T {
  return useSyncExternalStore(subscribe, () => select(state.drafts[state.kind]));
}

/** Replaces the current output's draft, or another output's when it names that kind. */
export function setDraft(next: Draft | ((draft: Draft) => Draft)) {
  const draft = typeof next === "function" ? next(getDraft()) : next;
  set({ ...state, drafts: { ...state.drafts, [draft.kind]: draft } });
}

export const updateDraft = (patch: Partial<Draft>) => setDraft((draft) => ({ ...draft, ...patch }));

/** Shows that output's own draft; nothing carries across. */
export function showKind(kind: Kind) {
  if (state.kind !== kind) set({ ...state, kind });
}

export const setPrompt = (prompt: string) => updateDraft({ prompt });

/** Sets fields; `undefined` returns a field to the model's default. A change leaves the preset. */
export function setSettings(change: Partial<Record<keyof Settings, unknown>>) {
  setDraft((draft) => {
    const settings: Record<string, unknown> = { ...draft.settings };
    for (const [key, value] of Object.entries(change)) {
      if (value === undefined) delete settings[key];
      else settings[key] = value;
    }
    return { ...draft, settings: settings as Partial<Settings> };
  });
}

/** The value a field has now: the person's change, else the model's Library default. */
export function valueOf<K extends keyof Settings>(
  settings: Partial<Settings>,
  profile: Profile | undefined,
  key: K,
): Settings[K] | undefined {
  return (settings[key] ?? (profile?.defaults[key] as JSONValue | undefined)) as
    | Settings[K]
    | undefined;
}
