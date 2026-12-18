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

/** A trail as the picker lists it: named by its first step, with how many steps it has. */
export type Trail = { ref: string; name: string; steps: number };

/** The trail's steps, newest first: what Studio lists, joined with what this page sent and is still making. */
export function useSteps() {
  // Every trail's steps, newest first; the last one seen of a trail is its first step.
  const sets = useQuery(() => queries.allSets(trails));
  const known = createMemo(() => {
    const found = new Map<string, Trail>();
    for (const { originRef: ref = "", name } of sets.data ?? [])
      found.set(ref, { ref, name, steps: (found.get(ref)?.steps ?? 0) + 1 });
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
      const making = !job || ["queued", "running"].includes(job.status);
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
      if (!["queued", "running"].includes(job.status)) return [];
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
    return [...sent, ...running, ...groups.values(), ...start];
  });
  return { steps, list, trails: known };
}
