// Iterate's trail: the steps one page has made, each one Generate, kept as the results' origin reference.
import { createSignal } from "solid-js";

import type { StoreJob, StudioRequest } from "../../api/types.gen";
import { persisted } from "../../lib/persisted";
import { page } from "../shell/pages";

type Body = StudioRequest<"POST /api/jobs">;

/** A step sent from this page that has no results listed yet. */
export type Pending = {
  key: number;
  prompt: string;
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

/** Whether the composer sends to Iterate: while its page shows. */
export const iterating = () => page() === "iterate";

export function newTrail() {
  save({ trail: fresh() });
  setPending([]);
}

/** Sends one step on the trail; its tiles show at once and fill in as its results arrive. */
export async function sendStep(body: Body, submit: (body: Body) => Promise<StoreJob>) {
  const key = Date.now();
  const size = body.request.size?.split("x");
  const step: Pending = {
    key,
    prompt: body.request.prompt ?? "",
    count: body.kind === "image" ? (body.request.count ?? 1) : 1,
    aspect: size?.length === 2 ? `${size[0]}/${size[1]}` : "1",
  };
  setPending((list) => [step, ...list]);
  try {
    const job = await submit({ ...body, trail: trail() });
    setPending((list) => list.map((s) => (s.key === key ? { ...s, job: job.id } : s)));
  } catch (e) {
    setPending((list) => list.filter((s) => s.key !== key));
    throw e;
  }
}
