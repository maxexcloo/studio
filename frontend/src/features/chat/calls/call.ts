// A generation call's inputs as its card shows them and Edit & Run changes them, read from and
// written back to the arguments of the tool it called.

import type { AssistantArea } from "../../../api/types.gen";
import { isRecord } from "../../../lib/values/is-record";

type Args = Record<string, unknown>;

/** What a call made with: its prompts, model, count, aspect, LoRAs and the items it starts from. */
export type CallInputs = {
  kind: "image" | "video" | "audio";
  prompts: string[];
  model: string;
  /** The saved recipe it runs, whose model it takes. */
  recipe: string;
  /** Zero where the tool takes no count or the call gave none. */
  count: number;
  aspect: string;
  loras: { name: string; strength?: number }[];
  /** The references a generation follows, or the gallery items an edit, animation or rerun starts from. */
  items: number[];
  /** What each voice an audio call clones says, by its place in `items`; blank where the call left it out. */
  transcripts: string[];
  /** Audio's length, zero for the model's own, with its instructions and the voice that speaks. */
  seconds: number;
  instructions: string;
  voice: string;
  /** The saved voices an audio call names, whose clips go before its `items`. */
  voices: string[];
};

/** Where each tool keeps its inputs; tools not listed have none to show. */
type Fields = { prompt?: string; model?: string; count?: number; items?: string };
const FIELDS: Record<string, Fields & { verbs: [string, string] }> = {
  animate: {
    prompt: "instruction",
    model: "generation_model",
    items: "ids",
    verbs: ["Animating", "Animated"],
  },
  edit: {
    prompt: "change",
    model: "generation_model",
    count: 100,
    items: "id",
    verbs: ["Editing", "Edited"],
  },
  generate: {
    prompt: "prompts",
    model: "models",
    count: 500,
    items: "references",
    verbs: ["Generating", "Generated"],
  },
  more_like_this: { count: 4, items: "id", verbs: ["Making", "Made"] },
  reuse: {
    prompt: "prompt",
    model: "model",
    count: 100,
    items: "ids",
    verbs: ["Remaking", "Remade"],
  },
};

/**
 * What a call that made something did, as it runs and once it has: Generating, Generated. An
 * animation of clips alone continues them: Extending, Extended.
 */
export const callVerbs = (name: string, extending = false): [string, string] =>
  extending ? ["Extending", "Extended"] : (FIELDS[name]?.verbs ?? ["Making", "Made"]);

/** The most a call's count may be, zero for a tool without one. */
export const maxCount = (name: string) => FIELDS[name]?.count ?? 0;

/** Whether a call takes words of the person's: prompts, a change or an instruction. */
export const takesPrompt = (name: string) => !!FIELDS[name]?.prompt;

/** Whether a call's items are a single item it can't go without, as an edit's image. */
export const singleItem = (name: string) => FIELDS[name]?.items === "id";

const parse = (json: string | undefined): Args => {
  try {
    const value: unknown = JSON.parse(json || "{}");
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
};

const text = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]) : []);
const ids = (v: unknown) =>
  (typeof v === "number" ? [v] : list(v)).filter((x): x is number => typeof x === "number");

// An animation with a finished prompt keeps it under prompt, else under instruction.
const promptKey = (name: string, a: Args) =>
  name === "animate" && text(a.prompt) ? "prompt" : FIELDS[name]?.prompt;

/** The question a call asked the person, empty for any other call. */
export const askedBy = (name: string, json: string | undefined) =>
  name === "ask" ? text(parse(json).question).trim() : "";

/** The picture, the part of it an edit keeps to and what that will show, for a call that names one. */
export function callArea(name: string, json: string | undefined) {
  const a = parse(json);
  if (name !== "edit" || typeof a.id !== "number" || !isRecord(a.area)) return undefined;
  const { left, top, right, bottom } = a.area as Record<string, unknown>;
  return [left, top, right, bottom].every((v) => typeof v === "number")
    ? { id: a.id, area: a.area as AssistantArea, change: text(a.change) }
    : undefined;
}

/** A call's inputs, or nothing for a tool without any to show. */
export function callInputs(name: string, json: string | undefined): CallInputs | undefined {
  const f = FIELDS[name];
  if (!f) return undefined;
  const a = parse(json);
  const prompts =
    name === "generate"
      ? [text(a.prompt), ...list(a.prompts).map(text)].filter(Boolean)
      : [text(a[promptKey(name, a) ?? ""])].filter(Boolean);
  const loras = list(a.loras).flatMap((l) =>
    isRecord(l) && typeof l.name === "string"
      ? [{ name: l.name, strength: l.strength as number | undefined }]
      : [],
  );
  const settings = isRecord(a.settings) ? a.settings : {};
  const seconds = a.seconds || settings.seconds;
  return {
    kind:
      name === "animate" || a.kind === "video"
        ? "video"
        : a.kind === "audio" || (!a.kind && list(a.voices).length)
          ? "audio"
          : "image",
    prompts,
    model: text(
      name === "generate"
        ? (list(a.models)[0] ?? (text(a.model) || list(a.model)[0]))
        : a[f.model ?? ""],
    ),
    recipe: text(a.recipe),
    count: f.count && typeof a.count === "number" ? a.count : 0,
    aspect: text(a.aspect),
    loras,
    items: ids(a[f.items ?? ""]),
    transcripts: list(a.transcripts).map(text),
    seconds: typeof seconds === "number" ? seconds : 0,
    instructions: text(settings.instructions),
    voice: text(settings.voice),
    voices: list(a.voices).map(text).filter(Boolean),
  };
}

/** The saved characters a call names, in lower case, as Studio finds them in any. */
export const callCharacters = (json: string | undefined) =>
  list(parse(json).characters).map((c) => text(c).trim().toLowerCase());

/** A call's arguments with the inputs that changed from `before` to `after` written in. */
export function withInputs(
  name: string,
  json: string | undefined,
  before: CallInputs,
  after: CallInputs,
) {
  const f = FIELDS[name]!;
  const a = parse(json);
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  if (!same(before.prompts, after.prompts)) {
    const key = promptKey(name, a)!;
    if (name === "generate") {
      delete a.prompt;
      a.prompts = after.prompts;
    } else a[key] = after.prompts[0] || undefined;
    // A change in the person's words replaces an edit's template.
    if (name === "edit" && a[key]) delete a.template;
  }
  if (before.model !== after.model) {
    if (name === "generate") delete a.model;
    // A model picked takes the recipe's place, unless only its LoRAs run.
    if (!a.recipe_loras_only) {
      delete a.recipe;
      delete a.recipe_closest;
    }
    // Default names no model, so the tool picks its own.
    if (!after.model) delete a[f.model!];
    else a[f.model!] = name === "generate" ? [after.model] : after.model;
  }
  if (before.count !== after.count) a.count = after.count;
  if (before.aspect !== after.aspect) {
    delete a.size;
    a.aspect = after.aspect || undefined;
  }
  if (!same(before.loras, after.loras)) a.loras = after.loras;
  if (!same(before.items, after.items)) {
    a[f.items!] = f.items === "id" ? after.items[0] : after.items;
    // Transcripts go by their reference's place, so they follow the references left.
    if (before.transcripts.length)
      a.transcripts = after.items.map((id) => before.transcripts[before.items.indexOf(id)] ?? "");
  }
  return a;
}
