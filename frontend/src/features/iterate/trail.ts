// Iterate's trail: the steps one page has made, each one Generate, kept as the results' origin reference.
import { createSignal } from "solid-js";

import type { StoreJob, StudioRequest } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";
import { askAssistant } from "../../queries/composer";
import { page } from "../shell/pages";

type Body = StudioRequest<"POST /api/jobs">;

/** A step sent from this page that has no results listed yet. */
export type Pending = {
  key: number;
  prompt: string;
  /** The short change typed, which the writer turned into the prompt. */
  change?: string;
  /** While the writer rewrites the last step's prompt. */
  writing?: boolean;
  /** How many results it makes, and their shape, so its tiles hold their place. */
  count: number;
  aspect: string;
  job?: number;
};

const fresh = () => `trail:${crypto.randomUUID()}`;
const [saved, save] = persisted("iterate", { trail: "" });
if (!saved.trail) save({ trail: fresh() });

/** The trail the page shows and adds to: the latest, until New Trail starts another. */
export const trail = () => saved.trail;
export const [pending, setPending] = createSignal<Pending[]>([]);
/** The newest step's prompt, which a typed change rewrites. */
export const [latest, setLatest] = createSignal("");
/** The chat model that rewrites a change, while Chat runs; without one a change is sent as typed. */
export const [writer, setWriter] = createSignal("");

/** Whether the composer sends to Iterate: while its page shows. */
export const iterating = () => page() === "iterate";

export function newTrail() {
  save({ trail: fresh() });
  setPending([]);
}

/**
 * Sends one step on the trail; its tiles show at once and fill in as its results arrive. After the
 * first step, what was typed is a change: the step shows it at once, the writer rewrites the last
 * step's prompt with it, and the step runs on the rewritten prompt, which then heads it.
 */
export async function sendStep(body: Body, submit: (body: Body) => Promise<StoreJob>) {
  const key = Date.now();
  const typed = body.request.prompt ?? "";
  const last = latest();
  const changing = !!(last && writer() && typed.trim());
  const size = body.request.size?.split("x");
  const step: Pending = {
    key,
    prompt: typed,
    writing: changing,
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
      update({ prompt, change: typed, writing: false });
    }
    const job = await submit({ ...body, request: { ...body.request, prompt }, trail: trail() });
    setPending((list) => list.map((s) => (s.key === key ? { ...s, job: job.id } : s)));
  } catch (e) {
    setPending((list) => list.filter((s) => s.key !== key));
    throw e;
  }
}
