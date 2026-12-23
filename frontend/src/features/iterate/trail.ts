// Iterate's trail: its steps, each one Generate, kept as the results' origin reference.
import { QueryObserver } from "@tanstack/solid-query";
import { createSignal, untrack } from "solid-js";

import type { ChatTrailStepWritten, StoreJob, StudioRequest } from "../../api/types.gen";
import { cachedJob, finished } from "../../data/core";
import { chatQueries } from "../../data/plugins/chat/queries";
import { undoable } from "../../lib/undo";
import { desktop, wide } from "../../lib/viewport";
import { queryClient } from "../../queries/client";
import { askTrailStep } from "../../queries/composer";
import { toast } from "../../ui/toast";
import { draft, updateDraft } from "../composer/draft";
import { settleProposal } from "../composer/proposal";
import { page } from "../shell/pages";

type Body = StudioRequest<"POST /api/jobs">;

/** A step sent from this page that has no results listed yet. */
export type Pending = {
  key: number;
  /** The trail it joins, whichever one shows. */
  trail: string;
  /** Whether Studio is still writing its prompt, before it has any jobs. */
  writing: boolean;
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

// A trail started from a picture names it after its UUID, so the picture heads it wherever it opens.
const fresh = (from?: number) => `trail:${crypto.randomUUID()}${from ? `:${from}` : ""}`;
/** The picture a trail started from, which heads it as its first step. */
export const seedOf = (ref: string) => Number(ref.split(":")[2]) || undefined;
/** Every trail's steps: sets of pictures, newest first, so the newest names the account's latest trail. */
export const trails = { "origin-ref-prefix": "trail:", kind: "image" };
/** A trail's results a page at a time, a few steps more than a screen shows, so it opens quickly. */
export const trailSteps = (ref: string) => ({
  "origin-ref": ref,
  verdict: "any",
  review: "any",
  limit: "12",
});
// The latest trail as Studio lists it; one picked or started in this page; one for an account with none.
export const [latestTrail, setLatestTrail] = createSignal<string>();
const [chosen, setChosen] = createSignal<string>();
const first = fresh();

/** The trail the page shows and adds to given the latest: that, until another is picked or started. */
export const trailAfter = (latest: string | undefined) => chosen() ?? latest ?? first;
/** The trail the page shows and adds to. */
export const trail = () => trailAfter(latestTrail());
export const [pending, setPending] = createSignal<Pending[]>([]);
/** Whether the open trail's newest change is still being written, so there is no prompt to change yet. */
export const writingStep = () => pending().some((p) => p.writing && p.trail === trail());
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
/** Whether the open trail was picked from the list, which Back then returns to. */
const [listed, setListed] = createSignal(false);
export { listed };
/** Shows the list over the open trail, which Back then returns to. */
export const showList = () => {
  setListed(false);
  setBrowsing(true);
};

/** Shows an earlier trail, whose next step builds on its newest. */
export function openTrail(ref: string) {
  if (ref !== trail()) {
    // Studio lists a step once it's made; those still being made stay, whichever trail they're on.
    setPending((list) =>
      list.filter(
        (p) =>
          !p.jobs.length ||
          p.jobs.some((id) => {
            const job = cachedJob(queryClient, id);
            return !job || !finished(job);
          }),
      ),
    );
    cancelEdit();
    cancelVary();
  }
  if (listing()) setListed(true);
  setChosen(ref);
  setBrowsing(false);
}

/**
 * Starts a fresh trail, from a picture when given, so the next change builds on that picture's
 * prompt; a step's picture branches its trail this way, leaving the trail it came from as it was.
 */
export const newTrail = (from?: number) => openTrail(fresh(from));

/** Keeps the open trail open, as deleting its newest step can make another the account's latest. */
export const keepTrail = () => setChosen(trail());

/** Forgets a step sent from this page, by its key in the trail. */
export const dropStep = (key: string) =>
  setPending((list) => list.filter((p) => `sent:${p.key}` !== key));

/** Forgets a trail being deleted, with a fresh one in its place if it's open. */
export function leaveTrail(ref: string) {
  setPending((list) => list.filter((p) => p.trail !== ref));
  if (ref !== trail()) return;
  cancelEdit();
  cancelVary();
  setChosen(fresh());
}

const MAX_VARIATIONS = 8;
/** A varied step's name: what was typed, as an instruction. */
const varyTitle = (typed: string) =>
  !typed ? "Vary" : /^(vary|random|different)/i.test(typed) ? typed : `Vary ${typed}`;

/**
 * Sends one step on the trail; its tiles show at once and fill in as its results arrive. After the
 * first step, what was typed is a change: Studio rewrites the last step's prompt with it and runs
 * the step on that, which then heads it. A change that asks to vary something, or a prompt being
 * varied, runs a job for each prompt written, all in one step. Studio writes apart from this page,
 * so this returns once it has the step; `failed` hears a step that came to nothing afterwards while
 * its trail still shows, and a toast says so otherwise. A prompt sent `verbatim` runs as written.
 */
export async function sendStep(
  body: Body,
  submit: (body: Body) => Promise<StoreJob>,
  mode: { verbatim: boolean; varying: string },
  failed: (message: string) => void,
) {
  const key = Date.now();
  // The step stays on this trail even when another is opened while it's being written.
  const ref = trail();
  // Nor does the page follow the account's latest trail once a step is sent on this one.
  setChosen(ref);
  const typed = body.request.prompt ?? "";
  const base = mode.varying || latest();
  const writing = !!(mode.varying || (!mode.verbatim && base && writer() && typed.trim()));
  const size = body.request.size?.split("x");
  const count = body.kind === "image" ? (body.request.count ?? 1) : 1;
  const variants = count > 1 ? Math.min(MAX_VARIATIONS, count) : 4;
  const step: Pending = {
    key,
    trail: ref,
    writing,
    prompt: mode.varying || typed,
    change: mode.varying ? varyTitle(typed.trim()) : undefined,
    count: mode.varying ? variants : count,
    aspect: size?.length === 2 ? `${size[0]}/${size[1]}` : "1",
    jobs: [],
    varied: !!mode.varying,
  };
  const update = (patch: Partial<Pending>) =>
    setPending((list) => list.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  const drop = () => setPending((list) => list.filter((s) => s.key !== key));
  setPending((list) => [step, ...list]);
  if (!writing) {
    try {
      update({ jobs: [(await submit({ ...body, trail: ref })).id] });
    } catch (e) {
      drop();
      throw e;
    }
    return;
  }
  const settle = (written: ChatTrailStepWritten) => {
    if (!written.error) {
      const { prompt = base, change, varied } = written,
        jobs = written.jobIds ?? [];
      update({ jobs, writing: false, prompt, change, varied, count: varied ? jobs.length : count });
      return;
    }
    drop();
    const here = iterating() && trail() === ref;
    if (here) failed(written.error);
    // A phone's composer, which shows the failure, is closed over the trail.
    if (!here || !desktop()) toast.error(written.error);
  };
  // Watched from before it's asked for, as its event can come ahead of the answer.
  const watch = new QueryObserver(queryClient, chatQueries.trailStep(ref, String(key)));
  const stop = watch.subscribe(({ data, error }) => {
    const written = error ? { error: error.message, key: "", trail: ref, varied: false } : data;
    if (!written) return;
    stop();
    untrack(() => settle(written));
  });
  const { kind, model, provider, request } = body;
  try {
    await askTrailStep({
      trail: ref,
      key: String(key),
      model: writer(),
      basePrompt: base,
      change: typed.trim() || undefined,
      title: step.change,
      vary: !!mode.varying,
      variants,
      job: { kind, model, provider, request },
    });
  } catch (e) {
    stop();
    drop();
    throw e;
  }
}
