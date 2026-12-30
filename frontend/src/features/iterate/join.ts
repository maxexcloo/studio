// A trail's steps, joined from what this page sent, the jobs making them and the results Studio lists.
import type { StoreJob, StoreMedia } from "../../api/types.gen";
import type { Pending } from "../composer/prompt/trail";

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

export const underWay = (job: StoreJob) => ["queued", "running"].includes(job.status);

const aspectOf = (m: StoreMedia) => `${m.width || 1}/${m.height || 1}`;

/** Whether a step's pictures, with the jobs still making them, have more than one prompt. */
const isVaried = (items: StoreMedia[], jobs: StoreJob[] = []) =>
  new Set([
    ...items.filter((m) => m.action !== "animate").map((m) => m.prompt),
    ...jobs.map((j) => j.prompt ?? ""),
  ]).size > 1;

/** What a job, by its ID while its state is unread, or one not sent yet still has to make beyond the step's results listed. */
const slotsOf = (
  id: number | undefined,
  job: StoreJob | undefined,
  count: number,
  items: StoreMedia[],
): Slot[] => {
  if (job && !underWay(job)) return [];
  const made = items.filter(
    (m) => (id !== undefined && m.jobId === id) || (job && m.prompt === job.prompt),
  ).length;
  return Array.from({ length: Math.max(0, count - made) }, (_, i) => ({ job, index: made + i }));
};

/** The most characters of a set's title Studio keeps. */
const MAX_TITLE = 240;
/** The title Studio gives the set of a step it writes. */
const titleOf = (p: Pending) => [...(p.change ?? p.prompt.trim())].slice(0, MAX_TITLE).join("");

/**
 * The steps sent, each still waiting to hear its jobs given those Studio's events already brought: a
 * job can be queued, and even done, before the answer that names it, and would show as a step of its
 * own beside the one that sent it. They are the trail's jobs newer than any known as it was sent, by
 * the title of a step Studio writes, which one sent as typed has none of.
 */
export function holdJobs(sent: Pending[], queued: StoreJob[], listed: StoreMedia[]): Pending[] {
  if (sent.every((p) => p.jobs.length)) return sent;
  const taken = new Set(sent.flatMap((p) => p.jobs));
  const found = [
    ...queued.filter((job) => !job.action),
    ...listed.flatMap((m) => (m.jobId && !m.action ? [{ ...m, id: m.jobId }] : [])),
  ].sort((a, b) => a.id - b.id);
  // Oldest first, so of two alike each takes its own.
  return sent
    .toReversed()
    .map((p) => {
      if (p.jobs.length) return p;
      const title = p.writing ? titleOf(p) : "";
      const its = found.filter(
        (f) =>
          f.id > p.after &&
          !taken.has(f.id) &&
          f.originRef === p.trail &&
          (f.setTitle ?? "") === title,
      );
      const [first] = its;
      if (!first) return p;
      const jobs = [
        ...new Set(
          its.filter((f) => f === first || (f.setId && f.setId === first.setId)).map((f) => f.id),
        ),
      ];
      for (const id of jobs) taken.add(id);
      if (!p.writing) return { ...p, jobs };
      const varied = p.varied || jobs.length > 1;
      return {
        ...p,
        jobs,
        writing: false,
        change: title,
        varied,
        count: varied ? Math.max(p.varied ? p.count : 0, jobs.length) : p.count,
        prompt: varied ? p.prompt : first.prompt || p.prompt,
      };
    })
    .toReversed();
}

/** The trail's steps, newest last. */
export function joinSteps(from: {
  trail: string;
  /** The steps this page sent, newest first, on any trail. */
  sent: Pending[];
  /** The trail's results, newest first. */
  listed: StoreMedia[];
  /** The jobs of the steps sent, as far as they are read. */
  jobs: StoreJob[];
  /** Every trail's jobs under way, whoever sent them. */
  queued: StoreJob[];
  /** The picture the trail started from. */
  start?: StoreMedia;
}): Step[] {
  const { trail, listed, queued, start } = from;
  const groups = new Map<string, Step>();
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
  const byId = new Map([...queued, ...from.jobs].map((job) => [job.id, job]));
  // A job gets its set as its results are saved, and they arrive before its own news of it.
  const savedIn = new Map(listed.flatMap((m) => (m.jobId ? [[m.jobId, m.setId] as const] : [])));
  const setOf = (id: number) => byId.get(id)?.setId ?? savedIn.get(id);
  const mySets = new Set<number>();
  const own = from.sent.filter((p) => p.trail === trail);
  const sent = own.map((p): Step => {
    const jobs = p.jobs.flatMap((id) => byId.get(id) ?? []);
    const set = p.jobs.map(setOf).find((id) => id);
    if (set) mySets.add(set);
    const saved = set ? groups.get(`set:${set}`) : undefined;
    if (saved) groups.delete(saved.key);
    const items = saved?.items ?? [];
    // A varied step, or one with wildcards, runs a job for each of its results; any other runs one
    // for them all. Studio answers wildcards with their first job, and the rest share its set.
    const rest = set ? queued.filter((j) => j.setId === set && !p.jobs.includes(j.id)) : [];
    const each = p.varied || rest.length ? 1 : (jobs[0]?.requestSummary?.count ?? p.count);
    return {
      key: `sent:${p.key}`,
      prompt: p.varied ? p.prompt : (saved?.prompt ?? p.prompt),
      change: saved?.change ?? p.change,
      items,
      jobs: [...jobs, ...rest],
      varied: !!p.varied || isVaried(items),
      writing: p.writing,
      waiting: [
        ...Array.from({ length: p.varied ? p.count : 1 }, (_, i) =>
          slotsOf(p.jobs[i], byId.get(p.jobs[i] ?? 0), each, items),
        ),
        ...rest.map((job) => slotsOf(job.id, job, job.requestSummary?.count ?? 1, [])),
      ].flat(),
      aspect: p.aspect,
    };
  });
  const mine = new Set(own.flatMap((p) => p.jobs));
  // The jobs of one run, such as a varied step's, share a set and so a step.
  const runs = new Map<string, StoreJob[]>();
  for (const job of queued) {
    if (job.originRef !== trail || job.action || !underWay(job)) continue;
    const set = setOf(job.id);
    if (mine.has(job.id) || (set && mySets.has(set))) continue;
    const key = set ? `set:${set}` : `job:${job.id}`;
    runs.set(key, [job, ...(runs.get(key) ?? [])]);
  }
  const running = [...runs].map(([key, jobs]): Step => {
    const saved = groups.get(key);
    groups.delete(key);
    const items = saved?.items ?? [];
    return {
      key,
      prompt: saved?.prompt ?? jobs[0].prompt ?? "",
      change: saved?.change,
      items,
      jobs,
      varied: isVaried(items, jobs),
      waiting: jobs.flatMap((job) => slotsOf(job.id, job, job.requestSummary?.count ?? 1, items)),
      aspect: jobs[0].requestSummary?.aspectRatio?.replace(":", "/") ?? "1",
    };
  });
  const first: Step[] = start
    ? [
        {
          key: `from:${start.id}`,
          prompt: start.prompt,
          items: [start],
          jobs: [],
          varied: false,
          waiting: [],
          aspect: aspectOf(start),
          source: start.originRef?.startsWith("trail:") ? start.originRef : undefined,
        },
      ]
    : [];
  // Each part is newest first, as Studio lists it; the trail reads down to its newest.
  return [...sent, ...running, ...groups.values(), ...first].reverse();
}
