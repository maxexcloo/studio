import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/solid-query";
import { createEffect, createMemo } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { queries } from "../../data/core";
import { pending, setLatestTrail, startedFrom, trailAfter, trails, trailSteps } from "./trail";

/** One Generate on the trail: its prompt, the change that wrote it, its results and the run still making them. */
export type Step = {
  key: string;
  prompt: string;
  change?: string;
  items: StoreMedia[];
  job?: StoreJob;
  /** Results still to come, and their shape. */
  waiting: number;
  aspect: string;
};

const aspectOf = (m: StoreMedia) => `${m.width || 1}/${m.height || 1}`;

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
  /** Every step's name, which a search matches. */
  text: string;
  /** Whether a step is being made. */
  making: boolean;
};

const COVERS = 3;
const underWay = (job: StoreJob) => ["queued", "running"].includes(job.status);

/** The trail's steps, newest last: what Studio lists, joined with what this page sent and is still making. */
export function useSteps() {
  // Every trail's steps, newest first; the last one seen of a trail is its first step.
  const sets = useQuery(() => queries.allSets(trails));
  const known = createMemo(() => {
    const found = new Map<string, Trail>();
    for (const { id, originRef: ref = "", name, latest, cover } of sets.data ?? []) {
      const t = found.get(ref);
      const covers = t?.covers ?? [];
      found.set(ref, {
        ref,
        name,
        steps: (t?.steps ?? 0) + 1,
        latest: t?.latest ?? latest,
        covers: cover && covers.length < COVERS ? [...covers, cover] : covers,
        first: id,
        text: `${t?.text ?? ""}\n${name.toLowerCase()}`,
        making: false,
      });
    }
    return [...found.values()];
  });
  const latest = () => known()[0]?.ref;
  createEffect(latest, (ref) => {
    if (ref) setLatestTrail(ref);
  });
  // The trail is known once Studio has said which is the latest, read here rather than after the
  // effect above, so the first request is the right trail's.
  const list = useInfiniteQuery(() => ({
    ...queries.media(trailSteps(trailAfter(latest()))),
    enabled: !sets.isPending,
  }));
  // Steps another page or device sent, while they run: the queue's jobs follow every job event.
  const queued = useQuery(() => queries.queueJobs());
  const jobs = useQueries(() => ({
    queries: pending().flatMap((p) => (p.job ? [queries.job(p.job)] : [])),
  }));
  const steps = createMemo(() => {
    const groups = new Map<string, Step>();
    const listed = list.data?.pages.flatMap((p) => p.items ?? []) ?? [];
    // A clip animated from a step's picture shows in that step, after the step's own results.
    const sets = new Map(listed.map((m) => [m.id, m.setId ?? m.id]));
    const parentSet = (m: StoreMedia) =>
      m.action === "animate" && m.parentId ? sets.get(m.parentId) : undefined;
    const clips = listed.filter((m) => parentSet(m));
    for (const m of [...listed.filter((m) => !parentSet(m)), ...clips]) {
      const key = `set:${parentSet(m) ?? m.setId ?? m.id}`;
      const step = groups.get(key);
      if (step) step.items.push(m);
      else
        groups.set(key, {
          key,
          prompt: m.prompt,
          change: m.setTitle,
          items: [m],
          waiting: 0,
          aspect: aspectOf(m),
        });
    }
    const byId = new Map(jobs.flatMap((q) => (q.data ? [[q.data.id, q.data] as const] : [])));
    const sent = pending().map((p): Step => {
      const job = p.job ? byId.get(p.job) : undefined;
      const listed = job?.setId ? groups.get(`set:${job.setId}`) : undefined;
      if (listed) groups.delete(listed.key);
      const items = listed?.items ?? [];
      const making = !job || underWay(job);
      return {
        key: `sent:${p.key}`,
        prompt: listed?.prompt ?? p.prompt,
        change: listed?.change ?? p.change,
        items,
        job,
        waiting: making ? Math.max(0, p.count - items.length) : 0,
        aspect: p.aspect,
      };
    });
    const mine = new Set(pending().flatMap((p) => (p.job ? [p.job] : [])));
    const running = (queued.data ?? []).flatMap((job): Step[] => {
      if (job.originRef !== trailAfter(latest()) || job.action || mine.has(job.id)) return [];
      if (!underWay(job)) return [];
      const listed = job.setId ? groups.get(`set:${job.setId}`) : undefined;
      if (listed) groups.delete(listed.key);
      const items = listed?.items ?? [];
      return [
        {
          key: `job:${job.id}`,
          prompt: listed?.prompt ?? job.prompt ?? "",
          change: listed?.change,
          items,
          job,
          waiting: Math.max(0, (job.requestSummary?.count ?? 1) - items.length),
          aspect: job.requestSummary?.aspectRatio?.replace(":", "/") ?? "1",
        },
      ];
    });
    const from = startedFrom();
    const start: Step[] =
      from?.trail === trailAfter(latest())
        ? [
            {
              key: `from:${from.item.id}`,
              prompt: from.item.prompt,
              items: [from.item],
              waiting: 0,
              aspect: aspectOf(from.item),
            },
          ]
        : [];
    // Each part is newest first, as Studio lists it; the trail reads down to its newest.
    return [...sent, ...running, ...groups.values(), ...start].reverse();
  });
  // The trails with the steps under way: those mark their trail, and list one with no results yet.
  const all = createMemo(() => {
    const open = trailAfter(latest());
    const jobOf = new Map(jobs.flatMap((q) => (q.data ? [[q.data.id, q.data] as const] : [])));
    const mine = new Set(pending().map((p) => p.job));
    const making = [
      ...pending().flatMap((p) => {
        const job = p.job ? jobOf.get(p.job) : undefined;
        return !job || underWay(job) ? [{ ref: open, name: p.prompt, at: p.key }] : [];
      }),
      ...(queued.data ?? []).flatMap((job) =>
        job.originRef?.startsWith("trail:") && !job.action && underWay(job) && !mine.has(job.id)
          ? [{ ref: job.originRef, name: job.prompt ?? "", at: job.createdAt }]
          : [],
      ),
    ].sort((a, b) => a.at - b.at);
    const found = new Map(known().map((t) => [t.ref, t]));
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
      });
    }
    return [...found.values()].sort((a, b) => b.latest - a.latest);
  });
  return { steps, list, trails: all, loading: () => sets.isPending };
}
