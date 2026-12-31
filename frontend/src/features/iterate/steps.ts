import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/solid-query";
import { createMemo } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { inSession, trail, trails, trailSteps } from "../../app/openers/trails";
import { page } from "../../app/pages/pages";
import { queries } from "../../data/cache/queries";
import { useQueueJobs } from "../../queries/jobs/jobs";
import { useItem } from "../../queries/media/media";
import { pending, seedOf } from "../composer/prompt/trail";
import { holdJobs, joinSteps, underWay } from "./join";

/** A trail as its list shows it, named by its first step. */
export type Trail = {
  ref: string;
  name: string;
  steps: number;
  /** When its newest result or step arrived. */
  latest: number;
  /** Its newest steps' pictures, newest first. */
  covers: number[];
  /** Its first step's set, whose title names it; none until that step has a result. */
  first?: number;
  /** Every step's name and prompt, which a search matches. */
  text: string;
  /** Whether a step is being made. */
  making: boolean;
  /** Whether it is pinned atop the list, by its first step's set. */
  pinned: boolean;
  /** Whether a step has a video, animated from one of its pictures. */
  videos: boolean;
  /** The models its steps used. */
  models: string[];
};

const COVERS = 3;
const isPicture = (m: StoreMedia) => m.kind === "image";

/** The trail's steps, newest last: what Studio lists, joined with what this page sent and is still making. */
export function useSteps() {
  // Every trail's steps, newest first; the last one seen of a trail is its first step.
  const sets = useQuery(() => queries.allSets(trails));
  const known = createMemo(() => {
    const found = new Map<string, Trail>();
    // Read only once loaded, as reading a query still loading suspends the whole page.
    for (const set of (sets.isSuccess && sets.data) || []) {
      const { id, originRef: ref = "", name, prompt = "", latest, cover, pinned, model } = set;
      const t = found.get(ref);
      const covers = t?.covers ?? [];
      const models = t?.models ?? [];
      found.set(ref, {
        ref,
        name,
        steps: (t?.steps ?? 0) + 1,
        latest: t?.latest ?? latest,
        covers: cover && covers.length < COVERS ? [...covers, cover] : covers,
        first: id,
        text: `${t?.text ?? ""}\n${name}\n${prompt}`.toLowerCase(),
        making: false,
        pinned: !!t?.pinned || !!pinned,
        videos: !!t?.videos || set.hasVideo,
        models: model && !models.includes(model) ? [...models, model] : models,
      });
    }
    return [...found.values()];
  });
  // Read only once a session is open, as the list needs none of its steps.
  const list = useInfiniteQuery(() => ({
    ...queries.media(trailSteps(trail())),
    enabled: inSession(),
  }));
  // Steps another page or device sent, while they run: ignore unrelated non-trail jobs so chat
  // progress ticks do not rebuild Iterate's steps while Iterate is hidden.
  const queued = useQueueJobs(
    (list) => list.filter((j) => !j.action && underWay(j) && j.originRef?.startsWith("trail:")),
    () => page() === "chat",
  );
  const seed = () => seedOf(trail()) ?? 0;
  const from = useItem(seed, () => !!seed());
  const jobs = useQueries(() => ({
    queries: pending().flatMap((p) => p.jobs.map((id) => queries.job(id))),
  }));
  const others = () => (queued.isSuccess ? (queued.data ?? []) : []);
  const own = () => jobs.flatMap((q) => (q.isSuccess && q.data ? [q.data] : []));
  const listed = () => (list.isSuccess ? list.data.pages.flatMap((p) => p.items ?? []) : []);
  // What was sent, holding the jobs Studio's events name before its answer does.
  const sent = createMemo(() => holdJobs(pending(), others(), listed()));
  const steps = createMemo(() =>
    joinSteps({
      trail: trail(),
      sent: sent(),
      listed: listed(),
      jobs: own(),
      queued: others(),
      // Read only once loaded, as reading a query still loading suspends the trail.
      start: from.isSuccess && from.data?.id === seedOf(trail()) ? from.data : undefined,
    }),
  );
  // The trails with the steps under way: those mark their trail, and list one with no results yet.
  const all = createMemo(() => {
    const jobOf = new Map([...others(), ...own()].map((job) => [job.id, job]));
    const mine = new Set(sent().flatMap((p) => p.jobs));
    const making = [
      ...sent().flatMap((p) => {
        const jobs = p.jobs.map((id) => jobOf.get(id));
        return !jobs.length || jobs.some((job) => !job || underWay(job))
          ? [{ ref: p.trail, name: p.prompt, at: p.key }]
          : [];
      }),
      ...others().flatMap((job) =>
        job.originRef?.startsWith("trail:") && !job.action && underWay(job) && !mine.has(job.id)
          ? [{ ref: job.originRef, name: job.prompt ?? "", at: job.createdAt }]
          : [],
      ),
    ].sort((a, b) => a.at - b.at);
    const found = new Map(known().map((t) => [t.ref, t]));
    // The open trail's results tell of a step before Studio's list of every trail's does.
    const open = found.get(trail()),
      shown = steps().filter((s) => !s.key.startsWith("from:") && s.items.some(isPicture)).length;
    if (open && shown > open.steps) found.set(open.ref, { ...open, steps: shown });
    const listed = new Set(found.keys());
    for (const { ref, name, at } of making) {
      const t = found.get(ref);
      found.set(ref, {
        ref,
        name: t?.name ?? name,
        steps: (t?.steps ?? 0) + (listed.has(ref) ? 0 : 1),
        latest: Math.max(t?.latest ?? 0, at),
        covers: t?.covers ?? [],
        first: t?.first,
        text: `${t?.text ?? ""}\n${name.toLowerCase()}`,
        making: true,
        pinned: !!t?.pinned,
        videos: !!t?.videos,
        models: t?.models ?? [],
      });
    }
    return [...found.values()].sort((a, b) => b.latest - a.latest);
  });
  return { steps, list, trails: all, loading: () => sets.isPending };
}
