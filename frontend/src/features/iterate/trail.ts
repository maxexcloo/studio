// Iterate's trail: its steps, each one Generate, kept as the results' origin reference.
import { createSignal } from "solid-js";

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
  job?: number;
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

/** Puts a step's prompt in the composer to edit, with Undo when it replaces something typed. */
export function editPrompt(prompt: string) {
  const before = draft().prompt,
    was = editingPrompt();
  if (before.trim() && before !== prompt)
    undoable("Draft replaced", () => {
      updateDraft({ prompt: before });
      setEditingPrompt(was);
    });
  settleProposal();
  updateDraft({ prompt });
  setEditingPrompt(true);
}

/** Drops the prompt being edited, so the composer takes a change again. */
export function cancelEdit() {
  if (!editingPrompt()) return;
  settleProposal();
  updateDraft({ prompt: "" });
  setEditingPrompt(false);
}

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

/**
 * Sends one step on the trail; its tiles show at once and fill in as its results arrive. After the
 * first step, what was typed is a change: the step shows it at once, the writer rewrites the last
 * step's prompt with it, and the step runs on the rewritten prompt, which then heads it. A prompt
 * sent `verbatim` runs as written.
 */
export async function sendStep(
  body: Body,
  submit: (body: Body) => Promise<StoreJob>,
  verbatim: boolean,
) {
  const key = Date.now();
  const typed = body.request.prompt ?? "";
  const last = latest();
  const changing = !!(!verbatim && last && writer() && typed.trim());
  const size = body.request.size?.split("x");
  const step: Pending = {
    key,
    prompt: typed,
    count: body.kind === "image" ? (body.request.count ?? 1) : 1,
    aspect: size?.length === 2 ? `${size[0]}/${size[1]}` : "1",
  };
  const update = (patch: Partial<Pending>) =>
    setPending((list) => list.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  setPending((list) => [step, ...list]);
  try {
    let prompt = typed;
    if (changing) {
      const out = await askAssistant({
        action: "ask-change",
        mode: "recreate",
        model: writer(),
        generationModel: body.model,
        prompt: last,
        change: typed,
      });
      prompt = typeof out.patch?.prompt === "string" ? out.patch.prompt : last;
      update({ prompt, change: typed });
    }
    const job = await submit({ ...body, request: { ...body.request, prompt }, trail: trail() });
    update({ job: job.id });
  } catch (e) {
    setPending((list) => list.filter((s) => s.key !== key));
    throw e;
  }
}
