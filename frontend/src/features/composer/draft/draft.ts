// The composer's one draft per output: the dock's prompt and the chips read and write it.
// Switching between Image, Video and Audio keeps each output's own draft; each survives a reload.
import { createSignal, createStore, snapshot } from "solid-js";

import { api, StudioError } from "../../../api/client";
import { aspectOf } from "../../../api/media";
import type {
  AssistantRecreation,
  StoreMedia,
  StoreRecipe,
  StoreSettings,
  StoreVoice,
} from "../../../api/types.gen";
import { persisted } from "../../../lib/saved/persisted";
import { fetchItem } from "../../../queries/media/media";
import type { MediaModel } from "../../../queries/models/models";
import { toast } from "../../../ui/notices/toast";
import { undoable } from "../../../ui/notices/undo";
import {
  aspectOf as nearestAspect,
  composerKind,
  sizeOn,
  type VideoMode,
} from "../../models/profile";
import { type DraftCharacter, pickedOf, shownIn } from "./character-prompt";
import { askedFor, type PromptSteps } from "./prompt-steps";
import { type Drafts, readSaved, shareDrafts } from "./saved-draft";

/** A seed picked at random, in the range every model takes. */
export const randomSeed = () => Math.floor(Math.random() * 4e9);

export type Kind = "image" | "video" | "audio";
/** The most LoRAs a run takes. */
export const MAX_LORAS = 8;
export type Lora = { name: string; strength: number; enabled: boolean; triggers?: string[] };
export type Compare = {
  axis: "model" | "seed" | "lora" | "prompt" | "size" | "matrix";
  /** What the axis takes; a matrix's are its prompts, or none for the draft's own. */
  values: string[];
  /** The LoRA axis: each compared LoRA with its own strengths, on top of the rest of the stack. */
  loras?: { name: string; values: string[] }[];
  /** Adds a run with none of the compared LoRAs. */
  without?: boolean;
  /** Every combination of the compared LoRAs' strengths rather than each LoRA alone. */
  mix?: boolean;
  /** The matrix axis: its models, how many images each prompt makes on each, and whether it waits after two a model. */
  models?: string[];
  count?: number;
  scout?: boolean;
};
export type Draft = {
  prompt: string;
  /** The steps the prompt took here, until it is emptied or replaced. */
  history?: PromptSteps;
  negative: string;
  model: string;
  aspect: string;
  size: string;
  /** Images a run makes; 0 follows the defaults. */
  count: number;
  seconds: number;
  steps?: number;
  guidance?: number;
  seed: string;
  sampler?: string;
  scheduler?: string;
  /** An image model's rebalance for the run, as its card lists it; unset follows the model's default. */
  rebalance?: boolean | string;
  /** How far an edit moves from its first picture, below 1 starting from it; unset is 1. */
  strength?: number;
  /** A mask's soft edge in pixels; unset is a hard edge. */
  feather?: number;
  quality?: string;
  resolution?: string;
  /** False makes a cloud video model that makes sound silent. */
  sound?: boolean;
  transparent: boolean;
  /** How this run shares the cards (`features/composer/settings/speeds.ts`), kept with the draft; unset is Automatic. */
  speed?: string;
  loras: Lora[];
  references: number[];
  /** The characters picked, with what each added. */
  characters: DraftCharacter[];
  /** Reference pictures for a video draft (separate from Start/End frames). */
  pictures: number[];
  /** Gallery videos a video draft takes as reference clips and as sounds, and audio as its song. */
  clips: number[];
  /** The clips sent without their sound. */
  muted: number[];
  sounds: number[];
  song: number[];
  /** Gallery audio an audio draft clones a voice from, and what each says, by ID. */
  voices: number[];
  transcripts: Record<string, string>;
  /** The video's frame its song starts at; unset is its first. */
  guideFrame?: number;
  mask: string;
  compare: Compare | null;
  upscale: boolean;
  /** The Upscale switch's upscaler, size ("2x", "4x" or a long side) and strength (0 to 1); unset follows the account's upscale choices. */
  upscaleModel?: string;
  upscaleSize?: string;
  upscaleStrength?: number;
  videoMode: VideoMode;
  parentId?: number;
  /** The Improve Prompt template Studio enhances the prompt with; unset follows Settings. */
  enhance?: string;
  /** The Enhance add-ons ticked; unset follows Settings. */
  enhanceAddOns?: string[];
  /** Audio's instructions (for music, its style) and the voice that speaks. */
  instructions?: string;
  voice?: string;
};

const fresh = (kind: Kind): Draft => ({
  prompt: "",
  negative: "",
  model: "",
  aspect: kind === "video" ? "16:9" : "1:1",
  size: "",
  count: 0,
  seconds: 0,
  seed: "",
  transparent: false,
  loras: [],
  references: [],
  characters: [],
  pictures: [],
  clips: [],
  muted: [],
  sounds: [],
  song: [],
  voices: [],
  transcripts: {},
  mask: "",
  compare: null,
  upscale: false,
  videoMode: "frames",
});

const filled = (kind: Kind, saved?: Draft): Draft => ({ ...fresh(kind), ...saved });
const saved = readSaved();
export const [composer, setComposer] = createStore<Drafts>({
  kind: composerKind(saved.kind ?? "") ?? "image",
  picked: saved.picked ?? false,
  image: filled("image", saved.image),
  video: filled("video", saved.video),
  audio: filled("audio", saved.audio),
});
/** Notes a draft's prompt as typed in this tab, or sent from it (`saved-draft.ts`). */
export const { typed: noteTyped, sent: noteSent } = shareDrafts(composer, filled, (theirs) => {
  setComposer((c) => {
    Object.assign(c, theirs);
  });
  setRevision((r) => r + 1);
});

/** Bumps on every draft change, so Clear's Undo can tell when the draft moved on. */
const [revision, setRevision] = createSignal(0);
export { revision };
const touch = () => setRevision((r) => r + 1);

/** The draft of the output being composed. */
export const draft = () => composer[composer.kind];
/**
 * Changes the draft of the output being composed, or of `kind`: what waits for Studio first notes
 * which it began in, as another may be open by the time its answer lands.
 */
export const updateDraft = (patch: Partial<Draft>, kind?: Kind) => {
  setComposer((c) => {
    const d = c[kind ?? c.kind];
    // A mask is painted over the first reference, so it goes when that picture does.
    const moved = patch.references && patch.references[0] !== d.references[0];
    // A clip taken out is no longer muted.
    const muted = patch.clips && d.muted.filter((id) => patch.clips!.includes(id));
    // Nor does a voice taken out keep its transcript.
    const said = { ...d.transcripts, ...patch.transcripts };
    const transcripts =
      patch.voices &&
      Object.fromEntries(patch.voices.flatMap((id) => (id in said ? [[id, said[id]!]] : [])));
    const emptied = patch.prompt !== undefined && !patch.prompt.trim();
    Object.assign(
      d,
      moved && { mask: "" },
      muted && { muted },
      emptied && { characters: pickedOf(d.characters), history: undefined },
      patch,
      transcripts && { transcripts },
    );
  });
  touch();
};
/** Updates the draft and returns its Undo, which puts back every field of `patch` and leaves the rest. */
export function changeDraft(patch: Partial<Draft>, kind = composer.kind) {
  const was = snapshot(composer[kind]);
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, was[k as keyof Draft]]));
  updateDraft(patch, kind);
  return () => updateDraft(before, kind);
}
export const switchKind = (kind: Kind) =>
  setComposer((c) => {
    c.kind = kind;
    c.picked = true;
  });
/** Turns the composer to the output a page lists, which isn't a choice made in it. */
export const followKind = (kind: Kind) =>
  setComposer((c) => {
    if (c.kind === kind) return;
    c.kind = kind;
    c.picked = false;
  });
/** The output to make on Videos while it lists both: videos unless audio was chosen in the composer. */
export const eitherKind = () => (composer.kind === "audio" && composer.picked ? "audio" : "video");

/**
 * The composer's Undo and Redo over whole-draft changes (Clear and replacing or swapping a draft):
 * each puts back the draft as it was, the one it leaves going on the other stack.
 */
type Step = { kind: Kind; draft: Draft };
const [history, setHistory] = createSignal<{ undo: Step[]; redo: Step[] }>({ undo: [], redo: [] });
export { history };
const remember = (kind: Kind) =>
  setHistory((h) => ({
    undo: [...h.undo.slice(-19), { kind, draft: snapshot(composer[kind]) }],
    redo: [],
  }));
const step = (from: "undo" | "redo", to: "undo" | "redo") => {
  const h = history(),
    last = h[from].at(-1);
  if (!last) return;
  setHistory({
    [from]: h[from].slice(0, -1),
    [to]: [...h[to], { kind: last.kind, draft: snapshot(composer[last.kind]) }],
  } as { undo: Step[]; redo: Step[] });
  setComposer((c) => {
    c.kind = last.kind;
    c.picked = true;
    c[last.kind] = last.draft;
  });
  touch();
};
export const undoDraft = () => step("undo", "redo");
export const redoDraft = () => step("redo", "undo");

/** An Undo that puts a kind's draft back as it was. */
const restore = (kind: Kind, before: Draft) => () => {
  setComposer((c) => {
    c[kind] = before;
  });
  touch();
};

/** True while the draft holds nothing Clear would take away. */
export function draftIsFresh() {
  const d = draft() as Record<string, unknown>,
    f = fresh(composer.kind) as Record<string, unknown>;
  return [...new Set([...Object.keys(d), ...Object.keys(f)])].every(
    (k) => JSON.stringify(d[k] ?? null) === JSON.stringify(f[k] ?? null),
  );
}

/** Clears the draft, which Undo puts back. */
export function clearDraft() {
  remember(composer.kind);
  setComposer((c) => {
    c[c.kind] = fresh(c.kind);
  });
  touch();
}

/** The last few drafts each output's draft replaced, newest first, to swap back in from Recent. */
export const [shelf, setShelf] = persisted<Record<Kind, Draft[]>>("draft-shelf", {
  image: [],
  video: [],
  audio: [],
});
/** The output's shelf without drafts of these prompts. */
const unshelve = (kind: Kind, ...prompts: string[]) =>
  shelf[kind]
    .filter((d) => !prompts.some((p) => d.prompt.trim() === p.trim()))
    .map((d) => snapshot(d));
/** Puts a draft with a prompt on its output's shelf, replacing one with the same prompt, less `taken`'s. */
const shelve = (kind: Kind, d: Draft, taken = d.prompt) =>
  setShelf({
    [kind]: [...(d.prompt.trim() ? [d] : []), ...unshelve(kind, d.prompt, taken)].slice(0, 5),
  });

/** Switches to a kind and replaces its draft, offering Undo when that drops a prompt of its own. */
function replaceDraft(kind: Kind, next: Draft, undo = true) {
  const before = snapshot(composer[kind]);
  if (undo && before.prompt.trim() && before.prompt !== next.prompt) {
    shelve(kind, before);
    undoable("Draft replaced", () => {
      setShelf({ [kind]: unshelve(kind, before.prompt) });
      restore(kind, before)();
    });
  }
  remember(kind);
  setComposer((c) => {
    c.kind = kind;
    c.picked = true;
    c[kind] = next;
  });
  touch();
}

/** Swaps the current output's draft with one from its shelf, which takes the current one's place. */
export function swapDraft(d: Draft) {
  const kind = composer.kind,
    next = { ...fresh(kind), ...snapshot(d) },
    current = snapshot(composer[kind]);
  shelve(kind, current, next.prompt);
  remember(kind);
  setComposer((c) => {
    c[kind] = next;
  });
  touch();
}

/**
 * Picks a model, keeping the prompt, references and LoRAs; its own defaults replace the settings,
 * but a chosen size keeps its shape at the model's usual resolution, a draft's on Fast. With
 * `drafting`, one picked by name drafts too.
 */
export const chooseModel = (p: MediaModel, drafting = false) => updateDraft(onModel(p, drafting));

function onModel(p: MediaModel, drafting = false) {
  return {
    model: p.id,
    steps: undefined,
    guidance: undefined,
    sampler: undefined,
    scheduler: undefined,
    rebalance: undefined,
    strength: undefined,
    feather: undefined,
    size: sizeOn(p, draft().size, drafting),
    seconds: 0,
    quality: p.qualities?.[0],
    resolution: undefined,
    sound: undefined,
    mask: p.caps.inpaint ? draft().mask : "",
  } satisfies Partial<Draft>;
}

/**
 * Runs a recipe in the draft, keeping its prompt, negative prompt, references, seed and count; one
 * without a size keeps the draft's shape, and one without a model changes only the LoRAs.
 */
export function applyRecipe(r: Pick<StoreRecipe, "model" | "settings">, p: MediaModel) {
  const s = r.settings,
    [w = 0, h = 0] = (s.size ?? "").split("x").map(Number);
  const loras = (s.loras ?? []).map((l) => ({ ...l, enabled: true }));
  const whole = (): Partial<Draft> => ({
    ...onModel(p),
    steps: s.steps,
    guidance: s.guidance,
    sampler: s.sampler,
    scheduler: s.scheduler,
    rebalance: s.rebalance as Draft["rebalance"],
    strength: s.strength,
    ...(w && h && { size: s.size, aspect: nearestAspect(w, h) }),
    seconds: s.seconds ?? 0,
    ...(s.quality && { quality: s.quality }),
    resolution: s.resolution,
    sound: s.sound,
    voice: s.voice,
    transparent: s.background === "transparent",
    loras,
  });
  const patch = r.model ? whole() : { loras };
  undoable(r.model ? "Recipe applied" : "LoRAs replaced", changeDraft(patch));
}

/** A fresh draft of a kind with a run's recorded settings, LoRAs and references. */
export const settled = (kind: Kind, p: StoreSettings): Draft => ({
  ...fresh(kind),
  negative: p.negative ?? "",
  size: p.size ?? "",
  count: p.count || 1,
  steps: p.steps,
  guidance: p.guidance,
  seed: p.seed ? String(p.seed) : "",
  sampler: p.sampler,
  scheduler: p.scheduler,
  rebalance: p.rebalance as Draft["rebalance"],
  strength: p.strength,
  feather: p.feather,
  resolution: p.resolution,
  sound: p.sound,
  instructions: p.instructions,
  voice: p.voice,
  quality: p.quality,
  transparent: p.background === "transparent",
  seconds: kind === "audio" || kind === "video" ? (p.seconds ?? 0) : 0,
  guideFrame: p.guideFrame,
  loras: (p.loras ?? []).map((l) => ({ ...l, enabled: true })),
  ...byRole(kind, p.references ?? []),
});

/** Recreate in Composer: an item's prompt, settings, LoRAs and references, with it as the parent. */
export function recreate(m: StoreMedia) {
  const kind = m.kind as Kind;
  replaceDraft(kind, {
    ...settled(kind, m.settings),
    prompt: m.prompt,
    history: askedFor(m.prompt, m.settings.negative),
    model: m.model || fresh(kind).model,
    aspect: aspectOf(m) ?? fresh(kind).aspect,
    characters: shownIn(m.characters),
    parentId: m.id,
  });
}

/** Use LoRAs in Composer: an item's LoRAs in its kind's draft, keeping everything else. */
export const takeLoras = (m: StoreMedia) =>
  replaceDraft(m.kind as Kind, {
    ...snapshot(composer[m.kind as Kind]),
    loras: (m.settings.loras ?? []).map((l) => ({ ...l, enabled: true })),
  });

/**
 * Use Prompt in Composer: a prompt from elsewhere in the draft, with its seed where it lists one,
 * keeping the draft's model and settings.
 */
export const usePrompt = (kind: Kind, prompt: string, negative: string, seed?: string) =>
  replaceDraft(kind, {
    ...snapshot(composer[kind]),
    prompt,
    characters: pickedOf(snapshot(composer[kind].characters)),
    history: undefined,
    negative,
    ...(seed === undefined ? {} : { seed }),
  });

/** The draft's lists of references: frames/image refs, video reference pictures, clips, sounds and its song, and an audio draft's voices. */
export const REFERENCE_FIELDS = [
  "references",
  "pictures",
  "clips",
  "sounds",
  "song",
  "voices",
] as const;
export type ReferenceField = (typeof REFERENCE_FIELDS)[number];

/** A request's references as the draft holds them: frames, reference pictures, clips, sounds and song, or voices. */
function byRole(
  kind: Kind,
  refs: { id: number; role?: string; muted?: boolean; text?: string }[],
): Partial<Draft> {
  const of = (role: string) => refs.filter((r) => r.role === role).map((r) => r.id);
  if (kind === "audio") return { voices: refs.map((r) => r.id), transcripts: wordsOf(refs) };
  if (kind !== "video")
    return {
      references: refs
        .filter((r) => !["video", "audio", "song"].includes(r.role!))
        .map((r) => r.id),
      pictures: [],
      clips: [],
      muted: [],
      sounds: [],
      song: [],
      videoMode: "frames" as VideoMode,
    };
  const start = refs.find((r) => !r.role || r.role === "start")?.id ?? 0;
  const end = refs.find((r) => r.role === "end")?.id ?? 0;
  const frames = end ? [start, end] : start ? [start] : [];
  const pictures = of("reference");
  const clips = of("video");
  const sounds = of("audio");
  return {
    references: frames,
    pictures,
    clips,
    muted: refs.filter((r) => r.muted).map((r) => r.id),
    sounds,
    song: of("song"),
    videoMode: (!frames.length && (pictures.length || clips.length || sounds.length)
      ? "references"
      : "frames") as VideoMode,
  };
}

const wordsOf = (refs: { id: number; text?: string }[]) =>
  Object.fromEntries(refs.flatMap((r) => (r.text ? [[String(r.id), r.text]] : [])));

/** What picked audio says, as far as Studio knows: the words it was made from. A transcript already written stays. */
export const saidBy = (items: Pick<StoreMedia, "id" | "prompt">[]) => ({
  ...wordsOf(items.map((m) => ({ id: m.id, text: m.prompt }))),
  ...snapshot(composer.audio.transcripts),
});

/** Adds audio to the audio draft as voices to clone, after `kept`. */
export const addVoices = (
  items: Pick<StoreMedia, "id" | "prompt">[],
  kept: number[] = composer.audio.voices,
) =>
  updateDraft(
    {
      voices: [...new Set([...kept, ...items.map((m) => m.id)])],
      transcripts: saidBy(items),
    },
    "audio",
  );

/** Has a saved voice speak the audio draft, in place of any other. */
export const speakAs = (v: Pick<StoreVoice, "media" | "transcript">) =>
  updateDraft(
    {
      voice: "",
      voices: [v.media],
      transcripts: { ...snapshot(composer.audio.transcripts), [v.media]: v.transcript },
    },
    "audio",
  );

/**
 * Adds an item as a reference to the draft of `kind`, or the image one from audio (Reference in
 * Composer, drag or paste), into an empty Start Frame (0) left before an End Frame if there is one.
 */
export function addReference(id: number, kind = composer.kind) {
  setComposer((c) => {
    if (kind === "audio" && c.kind === "audio") c.kind = "image";
    const d = c[kind === "video" ? "video" : "image"];
    const refs = kind === "video" && d.videoMode === "references" ? d.pictures : d.references;
    if (refs.includes(id)) return;
    if (refs === d.references && refs[0] === 0) refs[0] = id;
    else refs.push(id);
  });
  touch();
}

/** An image's or video's AI-written recreation as its draft, for review; `refId` joins as reference or start frame. */
export const stageRecreation = (
  m: StoreMedia,
  r: AssistantRecreation,
  refId?: number,
  target: "image" | "video" = m.kind === "video" ? "video" : "image",
) => {
  const written = {
    prompt: r.prompt ?? "",
    history: [
      { step: "written", model: r.writer, prompt: r.prompt, negative: r.negative },
    ] satisfies PromptSteps,
    negative: r.negative ?? "",
    model: r.model,
    loras: (r.loras ?? []).map(({ name, strength }) => ({ name, strength, enabled: true })),
    characters: shownIn(m.characters),
    references: refId ? [refId] : [],
    parentId: m.id,
  };
  if (target === "video") {
    replaceDraft("video", {
      ...fresh("video"),
      ...written,
      aspect: aspectOf(m) ?? fresh("video").aspect,
      seconds: r.seconds ? Math.round(r.seconds) : 0,
      videoMode: "frames",
    });
    return;
  }
  replaceDraft("image", {
    ...fresh("image"),
    ...written,
    size: r.size ?? "",
    aspect: aspectOf(m) ?? fresh("image").aspect,
  });
};

/** The picture a reference takes from an item: an image as it is, a video as its frame at `at`, or its last. */
export async function referenceOf(m: StoreMedia, at = Infinity) {
  if (m.kind !== "video") return m.id;
  const frame = await api.request("POST /api/reference-assets/from-gallery", {
    body: { mediaId: m.id, at: Math.max(0, Math.min(at, m.duration - 0.1)) },
  });
  return frame.id;
}

/** A gallery item dragged onto the composer, from a tile's link or Studio's own drag type. */
export const droppedId = (data: DataTransfer) =>
  Number(
    data.getData("application/x-studio-media") ||
      (data.getData("text/uri-list") || data.getData("text/plain")).match(
        /(?:images|videos|audio)\/(\d+)/,
      )?.[1],
  );

/** The picture a dropped item gives: an image as it is, a video as its last frame, and none (0) for audio. */
export const droppedReference = async (id: number) => {
  const m = await fetchItem(id);
  return m.kind === "audio" ? 0 : referenceOf(m);
};

/** What a reference that couldn't be added says. */
export const referenceFailed = () => void toast.error("Couldn't add the reference.");

/** Adds an item (a video as a frame) as a reference to the draft. */
export async function addItemReference(m: StoreMedia, at?: number, kind = composer.kind) {
  addReference(await referenceOf(m, at), kind);
}

/** Edit in Composer: the image draft, on `model` if given, edits the item's picture (a video's last frame). */
export async function editPicture(m: StoreMedia, model?: string, undo = true) {
  const id = await referenceOf(m);
  replaceDraft(
    "image",
    {
      ...snapshot(composer.image),
      ...(model && { model }),
      prompt: "",
      characters: shownIn(m.characters),
      history: undefined,
      // Unset, the edit comes out in the picture's own shape.
      size: "",
      resolution: undefined,
      references: [id],
      mask: "",
      compare: null,
      parentId: undefined,
    },
    undo,
  );
}

/** Animate in Composer: the video draft starts from the item as its first frame, with `prompt` if given. */
export const animate = (m: StoreMedia, prompt = "") =>
  replaceDraft("video", {
    ...fresh("video"),
    prompt,
    characters: shownIn(m.characters),
    references: [m.id],
    parentId: m.id,
  });

/** Open in Composer for a chat's call: a fresh draft of a kind with the call's settings. */
export const composeDraft = (kind: Kind, patch: Partial<Draft>) =>
  replaceDraft(kind, { ...fresh(kind), ...patch });

/**
 * Open in Composer for a chat's audio call: the voices it clones with what each says, by its place,
 * one the call left blank taking the words Studio made it from.
 */
export async function composeVoices(voices: number[], said: string[], patch: Partial<Draft>) {
  const refs = await Promise.all(
    voices.map(async (id, i) => ({
      id,
      // An item since deleted has no words to bring.
      text: said[i]?.trim()
        ? said[i]
        : await fetchItem(id).then(
            (m) => m.prompt,
            (e: unknown) => {
              if (e instanceof StudioError && e.status === 404) return "";
              throw e;
            },
          ),
    })),
  );
  composeDraft("audio", { ...patch, voices, transcripts: wordsOf(refs) });
}

/** Edit in Composer: a failed or past job's prompt, model and all it asked for, its mask too. */
export async function fromJob(job: { id: number; kind: string; model: string; prompt?: string }) {
  const kind = composerKind(job.kind)!;
  const { settings, mask, characters } = await api.request("GET /api/jobs/{id}/settings", {
    params: { id: String(job.id) },
  });
  replaceDraft(kind, {
    ...settled(kind, settings),
    prompt: job.prompt ?? "",
    history: askedFor(job.prompt ?? "", settings.negative),
    model: job.model,
    aspect: settings.aspect || fresh(kind).aspect,
    mask: mask ?? "",
    characters: shownIn(characters),
  });
}
