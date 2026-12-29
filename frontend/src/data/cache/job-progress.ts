// How far each running job is, kept apart from the job itself: steps arrive several times a second,
// and a write to the queue's list tells every reader of it. A job read from the cache reads its
// progress and phase from here, so only what shows them follows each step.
import { createStore } from "solid-js";

import type { StoreJob } from "../../api/types.gen.ts";

type Progress = {
  /** When the job last heard whole was saved; a copy saved since then says more than this. */
  at: number;
  phase?: string;
  progress: number;
};

const [steps, setSteps] = createStore<Record<number, Progress>>({});

const under = (job: StoreJob) => job.status === "running" || job.status === "cancelling";

/** Records how far a running job is, as of the job's own `updatedAt`. */
export function noteProgress(id: number, { at, phase, progress }: Progress) {
  setSteps((all) => {
    const known = all[id];
    if (!known) all[id] = { at, phase, progress };
    else Object.assign(known, { at, phase, progress });
  });
}

/** Forgets a job that has finished. */
export const dropProgress = (id: number) =>
  setSteps((all) => {
    delete all[id];
  });

/** A job's own copy for its readers, by the cached one, so the same job is always the same object. */
const live = new WeakMap<StoreJob, StoreJob>();
/** Not a plain object, so sharing structure between two reads keeps the job whole. */
const LIVE = {};

/** The job as readers take it: a running one's `progress` and `phase` follow its steps. */
export function liveJob(job: StoreJob): StoreJob {
  if (!under(job) || Object.getPrototypeOf(job) === LIVE) return job;
  let made = live.get(job);
  if (!made) {
    const now = () => {
      const step = steps[job.id];
      return step && step.at >= job.updatedAt ? step : job;
    };
    made = Object.defineProperties(Object.assign(Object.create(LIVE) as StoreJob, job), {
      phase: { enumerable: true, get: () => now().phase },
      progress: { enumerable: true, get: () => now().progress },
    });
    live.set(job, made);
  }
  return made;
}

export const liveJobs = (jobs: StoreJob[]) => jobs.map(liveJob);
