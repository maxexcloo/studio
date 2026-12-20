// Iterate's trail: its steps, each one Generate, kept as the results' origin reference.
import { createSignal, flush } from "solid-js";

import type { StoreJob, StoreMedia, StudioRequest } from "../../api/types.gen";
import { undoable } from "../../lib/undo";
import { wide } from "../../lib/viewport";
import { askAssistant } from "../../queries/composer";
import { draft, updateDraft } from "../composer/draft";
import { settleProposal } from "../composer/proposal";
import { page } from "../shell/pages";

type Body = StudioRequest<"POST /api/jobs">;

/** A step sent from this page that has no results listed yet. */
export type Pending = {
  key: number;
  prompt: string;
  /** The short change typed, which the writer turned into the prompt. */
  change?: string;
  /** How many results it makes, and their shape, so its tiles hold their place. */
  count: number;
  aspect: string;
  /** Its jobs so far: one, or one for each prompt of a varied step. */
  jobs: number[];
  /** Whether its results each have a prompt of their own, varied from this one. */
  varied?: boolean;
};

const fresh = () => `trail:${crypto.randomUUID()}`;
/** Every trail's steps: sets of pictures, newest first, so the newest names the account's latest trail. */
export const trails = { "origin-ref-prefix": "trail:", kind: "image" };
/** A trail's results a page at a time, a few steps more than a screen shows, so it opens quickly. */
export const trailSteps = (ref: string) => ({ "origin-ref": ref, limit: "12" });
// The latest trail as Studio lists it; one picked or started in this page; one for an account with none.
export const [latestTrail, setLatestTrail] = createSignal<string>();
const [chosen, setChosen] = createSignal<string>();
/** The picture New Trail started from, which heads that trail as its first step. */
export const [startedFrom, setStartedFrom] = createSignal<{ trail: string; item: StoreMedia }>();
const first = fresh();

/** The trail the page shows and adds to given the latest: that, until another is picked or started. */
export const trailAfter = (latest: string | undefined) => chosen() ?? latest ?? first;
/** The trail the page shows and adds to. */
export const trail = () => trailAfter(latestTrail());
export const [pending, setPending] = createSignal<Pending[]>([]);
/** The newest step's prompt, which a typed change rewrites. */
export const [latest, setLatest] = createSignal("");
/** The chat model that rewrites a change, while Chat runs; without one a change is sent as typed. */
export const [writer, setWriter] = createSignal("");

/** Whether the composer holds a step's own prompt, which then runs as written rather than as a change. */
export const [editingPrompt, setEditingPrompt] = createSignal(false);

/** The prompt being varied, while the composer takes what to vary in it rather than a change. */
export const [varyingPrompt, setVaryingPrompt] = createSignal("");

/** Has the composer take a change again, and returns what puts its edit or vary mode back. */
export function leaveModes() {
  const initialEditing = editingPrompt(),
    initialVarying = varyingPrompt();
  setEditingPrompt(false);
  setVaryingPrompt("");
  return () => {
    setEditingPrompt(initialEditing);
    setVaryingPrompt(initialVarying);
  };
}

/** Replaces the composer's text as its mode changes, with Undo when that loses something typed. */
function replaceDraft(prompt: string) {
  const before = draft().prompt,
    restore = leaveModes();
  if (before.trim() && before !== prompt)
    undoable("Draft replaced", () => {
      updateDraft({ prompt: before });
      restore();
    });
  settleProposal();
  updateDraft({ prompt });
}

/** Puts a step's prompt in the composer to edit. */
export function editPrompt(prompt: string) {
  replaceDraft(prompt);
  setEditingPrompt(true);
}

/** Has the composer ask what to vary in a prompt; what is typed stays when only the prompt changes. */
export function varyPrompt(prompt: string) {
  if (!varyingPrompt()) replaceDraft("");
  setVaryingPrompt(prompt);
}

/** Drops the prompt being edited or varied, so the composer takes a change again. */
function cancelModes() {
  settleProposal();
  updateDraft({ prompt: "" });
  leaveModes();
}
export const cancelEdit = () => {
  if (editingPrompt()) cancelModes();
};
export const cancelVary = () => {
  if (varyingPrompt()) cancelModes();
};

/** Whether the composer sends to Iterate: while its page shows. */
export const iterating = () => page() === "iterate";

/** Whether the list of trails takes the open one's place, where there is no room to show it beside. */
const [browsing, setBrowsing] = createSignal(false);
export { setBrowsing };
export const listing = () => browsing() && !wide();

/** Shows an earlier trail, whose next step builds on its newest. */
export function openTrail(ref: string) {
  // Picking the trail already open keeps the steps it's still making.
  if (ref !== trail()) {
    setPending([]);
    cancelEdit();
    cancelVary();
  }
  setChosen(ref);
  setBrowsing(false);
}

/** Starts a fresh trail, from a picture when given, so the next change builds on that picture's prompt. */
export function newTrail(from?: StoreMedia) {
  const id = fresh();
  openTrail(id);
  setStartedFrom(from && { trail: id, item: from });
}

const MAX_VARIATIONS = 8;
/** A varied step's name: what was typed, as an instruction. */
const varyTitle = (typed: string) =>
  !typed ? "Vary" : /^(vary|random|different)/i.test(typed) ? typed : `Vary ${typed}`;

/**
 * Sends one step on the trail; its tiles show at once and fill in as its results arrive. After the
 * first step, what was typed is a change: the step shows it at once, the writer rewrites the last
 * step's prompt with it, and the step runs on the rewritten prompt, which then heads it. A change
 * that asks to vary something, or a prompt being varied, runs a job for each prompt the writer
 * gives, all in one step. A prompt sent `verbatim` runs as written.
 */
export async function sendStep(
  body: Body,
  submit: (body: Body) => Promise<StoreJob>,
  mode: { verbatim: boolean; varying: string },
) {
  const key = Date.now();
  // The step stays on this trail even when another is opened while it's being written.
  const ref = trail();
  const typed = body.request.prompt ?? "";
  const base = mode.varying || latest();
  const changing = !!(!mode.verbatim && base && writer() && typed.trim());
  const size = body.request.size?.split("x");
  const count = body.kind === "image" ? (body.request.count ?? 1) : 1;
  const variants = count > 1 ? Math.min(MAX_VARIATIONS, count) : 4;
  const step: Pending = {
    key,
    prompt: mode.varying || typed,
    change: mode.varying ? varyTitle(typed.trim()) : undefined,
    count: mode.varying ? variants : count,
    aspect: size?.length === 2 ? `${size[0]}/${size[1]}` : "1",
    jobs: [],
    varied: !!mode.varying,
  };
  const update = (patch: Partial<Pending>) =>
    setPending((list) => list.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  setPending((list) => [step, ...list]);
  try {
    let prompt = typed;
    if (mode.varying || changing) {
      const out = await askAssistant({
        ...(mode.varying ? { action: "vary" } : { action: "ask-change", mode: "recreate" }),
        model: writer(),
        generationModel: body.model,
        prompt: base,
        change: typed.trim() || undefined,
        variants,
      });
      if (out.variations?.length) {
        update({
          prompt: base,
          change: step.change ?? typed,
          count: out.variations.length,
          varied: true,
        });
        return await sendVariations(out.variations);
      }
      prompt = typeof out.patch?.prompt === "string" ? out.patch.prompt : base;
      update({ prompt, change: typed });
    }
    const job = await submit({ ...body, request: { ...body.request, prompt }, trail: ref });
    update({ jobs: [job.id] });
  } catch (e) {
    setPending((list) => list.filter((s) => s.key !== key));
    throw e;
  }

  /** Runs each prompt as a job of one run, so they share a set; one refused leaves the others. */
  async function sendVariations(prompts: string[]) {
    const run = `vary:${crypto.randomUUID()}`;
    const jobs: number[] = [];
    let refused: unknown;
    for (const prompt of prompts)
      try {
        const request = { ...body.request, prompt, count: 1 };
        jobs.push((await submit({ ...body, request, trail: ref, run })).id);
        update({ jobs: [...jobs] });
        // The next submit's transaction would hold this write until it settles.
        flush();
      } catch (e) {
        refused = e;
      }
    if (!jobs.length) throw refused;
    update({ count: jobs.length });
  }
}
