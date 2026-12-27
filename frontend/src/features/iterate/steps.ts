import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/solid-query";
import { createMemo } from "solid-js";

import type { StoreJob, StoreMedia } from "../../api/types.gen";
import { queries } from "../../data/core";
import { useQueueJobs } from "../../queries/jobs";
import { useItem } from "../../queries/media";
import { page } from "../shell/pages";
import { trail, trails } from "./shown";
import { pending, seedOf, trailSteps } from "./trail";

/** A result still to come: the job making it, once sent, and which of that job's results it is. */
export type Slot = { job?: StoreJob; index: number };

/** One Generate on the trail: its prompt, the change that wrote it, its results and the jobs making them. */
export type Step = {
  key: string;
  prompt: string;
  change?: string;
  items: StoreMedia[];
  jobs: StoreJob[];
  /** Whether its pictures each have a prompt of their own, varied from one. */
  varied: boolean;
  /** Whether its prompt is still being written, so its heading is the change typed. */
  writing?: boolean;
  /** Results still to come, and their shape. */
  waiting: Slot[];
  aspect: string;
  /** The trail its picture came from, for the picture a trail started from. */
  source?: string;
};

const aspectOf = (m: StoreMedia) => `${m.width || 1}/${m.height || 1}`;

/** Whether a step's pictures, with the jobs still making them, have more than one prompt. */
const isVaried = (items: StoreMedia[], jobs: StoreJob[] = []) =>
  new Set([
    ...items.filter((m) => m.action !== "animate").map((m) => m.prompt),
    ...jobs.map((j) => j.prompt ?? ""),
  ]).size > 1;

/** What a job, or one not sent yet, still has to make beyond the step's results listed. */
const slotsOf = (job: StoreJob | undefined, count: number, items: StoreMedia[]): Slot[] => {
  if (job && !underWay(job)) return [];
  const made = job ? items.filter((m) => m.prompt === job.prompt).length : 0;
  return Array.from({ length: Math.max(0, count - made) }, (_, i) => ({ job, index: made + i }));
};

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
const underWay = (job: StoreJob) => ["queued", "running"].includes(job.status);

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
  const list = useInfiniteQuery(() => queries.media(trailSteps(trail())));
  // Steps another page or device sent, while they run: ignore unrelated non-trail jobs so chat
  // progress ticks do not rebuild Iterate's steps while Iterate is hidden.
  const queued = useQueueJobs(
    (list) => list.filter((j) => !j.action && underWay(j) && j.originRef?.startsWith("trail:")),
    () => page() === "iterate",
  );
  const seed = () => seedOf(trail()) ?? 0;
  const from = useItem(seed, () => !!seed());
  const jobs = useQueries(() => ({
    queries: pending().flatMap((p) => p.jobs.map((id) => queries.job(id))),
  }));
  const steps = createMemo(() => {
    const groups = new Map<string, Step>();
    const listed = list.isSuccess ? list.data.pages.flatMap((p) => p.items ?? []) : [];
    // A clip animated from a step's picture shows in that step, after the step's own results.
    const sets = new Map(listed.map((m) => [m.id, m.setId ?? m.id]));
    const parentSet = (m: StoreMedia) =>
      m.action === "animate" && m.parentId ? sets.get(m.parentId) : undefined;
    const clips = listed.filter((m) => parentSet(m));
    for (const m of [...listed.filter((m) => !parentSet(m)), ...clips]) {
      const key = `set:${parentSet(m) ?? m.setId ?? m.id}`;
      const step = groups.get(key);
      if (step) {
        step.items.push(m);
        // A result that just arrived may not carry its set's title yet.
        step.change ||= m.setTitle;
      } else
        groups.set(key, {
          key,
          prompt: m.prompt,
          change: m.setTitle,
          items: [m],
          jobs: [],
          varied: false,
          waiting: [],
          aspect: aspectOf(m),
        });
    }
    for (const step of groups.values()) step.varied = isVaried(step.items);
    const byId = new Map(
      jobs.flatMap((q) => (q.isSuccess && q.data ? [[q.data.id, q.data] as const] : [])),
    );
    const mySets = new Set<number>();
    const open = trail();
    const own = pending().filter((p) => p.trail === open);
    const others = queued.isSuccess ? (queued.data ?? []) : [];
    const sent = own.map((p): Step => {
      const jobs = p.jobs.flatMap((id) => byId.get(id) ?? []);
      const set = jobs.find((job) => job.setId)?.setId;
      if (set) mySets.add(set);
      const listed = set ? groups.get(`set:${set}`) : undefined;
      if (listed) groups.delete(listed.key);
      const items = listed?.items ?? [];
      // A varied step, or one with wildcards, runs a job for each of its results; any other runs one
      // for them all. Studio answers wildcards with their first job, and the rest share its set.
      const rest = set ? others.filter((j) => j.setId === set && !p.jobs.includes(j.id)) : [];
      const each = p.varied || rest.length ? 1 : (jobs[0]?.requestSummary?.count ?? p.count);
      return {
        key: `sent:${p.key}`,
        prompt: p.varied ? p.prompt : (listed?.prompt ?? p.prompt),
        change: listed?.change ?? p.change,
        items,
        jobs: [...jobs, ...rest],
        varied: !!p.varied || isVaried(items),
        writing: p.writing,
        waiting: [
          ...Array.from({ length: p.varied ? p.count : 1 }, (_, i) =>
            slotsOf(byId.get(p.jobs[i] ?? 0), each, items),
          ),
          ...rest.map((job) => slotsOf(job, job.requestSummary?.count ?? 1, [])),
        ].flat(),
        aspect: p.aspect,
      };
    });
    const mine = new Set(own.flatMap((p) => p.jobs));
    // The jobs of one run, such as a varied step's, share a set and so a step.
    const runs = new Map<string, StoreJob[]>();
    for (const job of others) {
      if (job.originRef !== open || job.action || !underWay(job)) continue;
      if (mine.has(job.id) || (job.setId && mySets.has(job.setId))) continue;
      const key = job.setId ? `set:${job.setId}` : `job:${job.id}`;
      runs.set(key, [job, ...(runs.get(key) ?? [])]);
    }
    const running = [...runs].map(([key, jobs]): Step => {
      const listed = groups.get(key);
      groups.delete(key);
      const items = listed?.items ?? [];
      return {
        key,
        prompt: listed?.prompt ?? jobs[0].prompt ?? "",
        change: listed?.change,
        items,
        jobs,
        varied: isVaried(items, jobs),
        waiting: jobs.flatMap((job) => slotsOf(job, job.requestSummary?.count ?? 1, items)),
        aspect: jobs[0].requestSummary?.aspectRatio?.replace(":", "/") ?? "1",
      };
    });
    // Read only once loaded, as reading a query still loading suspends the trail.
    const item = from.isSuccess ? from.data : undefined;
    const start: Step[] =
      item && item.id === seedOf(open)
        ? [
            {
              key: `from:${item.id}`,
              prompt: item.prompt,
              items: [item],
              jobs: [],
              varied: false,
              waiting: [],
              aspect: aspectOf(item),
              source: item.originRef?.startsWith("trail:") ? item.originRef : undefined,
            },
          ]
        : [];
    // Each part is newest first, as Studio lists it; the trail reads down to its newest.
    return [...sent, ...running, ...groups.values(), ...start].reverse();
  });
  // The trails with the steps under way: those mark their trail, and list one with no results yet.
  const all = createMemo(() => {
    const jobOf = new Map(
      jobs.flatMap((q) => (q.isSuccess && q.data ? [[q.data.id, q.data] as const] : [])),
    );
    const mine = new Set(pending().flatMap((p) => p.jobs));
    const making = [
      ...pending().flatMap((p) => {
        const jobs = p.jobs.map((id) => jobOf.get(id));
        return !jobs.length || jobs.some((job) => !job || underWay(job))
          ? [{ ref: p.trail, name: p.prompt, at: p.key }]
          : [];
      }),
      ...(queued.isSuccess ? (queued.data ?? []) : []).flatMap((job) =>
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
        pinned: !!t?.pinned,
        videos: !!t?.videos,
        models: t?.models ?? [],
      });
    }
    return [...found.values()].sort((a, b) => b.latest - a.latest);
  });
  return { steps, list, trails: all, loading: () => sets.isPending };
}
