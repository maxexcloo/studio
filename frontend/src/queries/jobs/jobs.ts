// The queue: jobs that are waiting, running, stopping or failed, and the queue's state, from
// the data layer, whose sync keeps both current; finished jobs leave the list.
import { useMutation, useQuery } from "@tanstack/solid-query";
import { createMemo } from "solid-js";

import { api } from "../../api/client";
import type {
  QueueRetryOutcome,
  StoreJob,
  StoreQueueState,
  StudioRequest,
} from "../../api/types.gen";
import { keys, queries } from "../../data/cache/queries";
import { cancelMutation, submitMutation } from "../../data/changes/mutations";
import { cachedJob, upsertJob, type Preview } from "../../data/items/jobs";
import { queryClient, reportError, shared, useRollback } from "../client/client";
import { useObserved } from "../client/observed";

/** The queue's jobs, read once for every reader. */
const queueJobs = shared(() => useObserved(() => queries.queueJobs()));
/**
 * The queue's jobs, or what select takes from them; none while `enabled` says no. Its `data` never
 * suspends, and throws only where the queue has never been read.
 */
export function useQueueJobs<T = StoreJob[]>(
  select?: (jobs: StoreJob[]) => T,
  enabled?: () => boolean,
) {
  const queue = queueJobs();
  const pick = select ?? ((jobs: StoreJob[]) => jobs as T);
  const on = () => (enabled ? enabled() : true);
  const picked = createMemo(() => {
    if (!on()) return pick([]);
    return queue.data && pick(queue.data);
  });
  return {
    get data() {
      const data = picked();
      if (data === undefined && on() && queue.isError) throw queue.error;
      return data;
    },
    get isPending() {
      return on() && queue.isPending;
    },
    /** Whether there are jobs to read, an empty queue's or a disabled reader's included. */
    get isSuccess() {
      return !on() || queue.data !== undefined;
    },
  };
}
export const useQueueState = shared(() =>
  useQuery(
    () => queries.queue(),
    () => queryClient,
  ),
);
/** A running job's latest partial image of each output, by output index; job events fill them in. */
export const usePreviews = (job: () => number, enabled?: () => boolean) => {
  const previews = useObserved(() => {
    const on = enabled ? enabled() : true;
    const id = job();
    return {
      queryKey: on && id ? keys.previews(id) : (["previews", "idle"] as const),
      queryFn: (): Preview[] => [],
      enabled: on && !!id,
      initialData: [] as Preview[],
    };
  });
  return (): Record<number, string> =>
    Object.fromEntries((previews.data ?? []).map((p) => [p.index, p.url]));
};

const write =
  <T>(fn: (v: T) => Promise<unknown>) =>
  () =>
    useMutation(() => ({ mutationFn: fn }));

type Undo = () => void;
/** A change shown at once, which `change` makes and returns how to put back should Studio refuse it. */
const control =
  <T, R>(fn: (v: T) => Promise<R>, change: (v: T) => Undo, done?: (answer: R, v: T) => void) =>
  () =>
    useRollback<R, Error, T, Undo>({
      mutationFn: fn,
      onError: (_error, _v, undo) => undo?.(),
      onMutate: change,
      onSuccess: done,
    });

const setQueue = (change: (jobs: StoreJob[]) => StoreJob[]) =>
  queryClient.setQueryData<StoreJob[]>(keys.queueJobs, (jobs) => jobs && change(jobs));

/**
 * Changes the listed jobs `change` returns anew, and drops those it returns nothing for. Undoing puts
 * back each one still as this left it, so what events have said since stands.
 */
export function changeJobs(change: (job: StoreJob) => StoreJob | undefined): Undo {
  const listed = () => queryClient.getQueryData<StoreJob[]>(keys.queueJobs) ?? [];
  const before = listed();
  const changed = new Map<number, { was: StoreJob; now?: StoreJob }>();
  const next = before.flatMap((was) => {
    const now = change(was);
    if (now !== was) changed.set(was.id, { was, now });
    return now ? [now] : [];
  });
  if (!changed.size) return () => {};
  setQueue(() => next);
  // The cache keeps its own copy of what it is given.
  for (const job of listed()) if (changed.has(job.id)) changed.get(job.id)!.now = job;
  return () =>
    setQueue((jobs) => {
      const here = new Set(jobs.map((job) => job.id));
      const back = [...changed.values()].flatMap(({ was, now }) => {
        const known = cachedJob(queryClient, was.id);
        const over = known && known.updatedAt > was.updatedAt;
        return now || here.has(was.id) || over ? [] : [was];
      });
      const kept = jobs.map((job) => {
        const mine = changed.get(job.id);
        return mine && mine.now === job ? mine.was : job;
      });
      // Newest first, as Studio lists them.
      return back.length ? [...kept, ...back].sort((a, b) => b.id - a.id) : kept;
    });
}

/** Changes the queue's state, and puts back the fields it changed that still read as it left them. */
export function changeState(fields: (state: StoreQueueState) => Partial<StoreQueueState>): Undo {
  const before = queryClient.getQueryData<StoreQueueState>(keys.queue);
  if (!before) return () => {};
  const given = fields(before);
  queryClient.setQueryData<StoreQueueState>(keys.queue, { ...before, ...given });
  const after = queryClient.getQueryData<StoreQueueState>(keys.queue)!;
  const names = Object.keys(given) as (keyof StoreQueueState)[];
  return () =>
    queryClient.setQueryData<StoreQueueState>(
      keys.queue,
      (now) =>
        now && {
          ...now,
          ...Object.fromEntries(
            names.filter((name) => now[name] === after[name]).map((name) => [name, before[name]]),
          ),
        },
    );
}

const all = () => true;
const inGroup = (group: number) => (job: StoreJob) => job.groupId === group;
/** Drops the waiting jobs `of` picks and, unless only those stop, shows the running ones stopping. */
const stopping = (of: (job: StoreJob) => boolean, waitingOnly = false) =>
  changeJobs((job) => {
    if (!of(job)) return job;
    if (job.status === "queued") return undefined;
    return job.status === "running" && !waitingOnly ? { ...job, status: "cancelling" } : job;
  });
const clearing = (of: (job: StoreJob) => boolean) =>
  changeJobs((job) => (job.status === "failed" && of(job) ? undefined : job));
/** Shows failed jobs waiting again, until Studio's answer brings the jobs that stand in for them. */
const retrying = (of: (job: StoreJob) => boolean) =>
  changeJobs((job) =>
    job.status === "failed" && job.retryable && of(job)
      ? { ...job, error: undefined, retryAt: undefined, status: "queued", waiting: undefined }
      : job,
  );
/** Drops a retried job once its new one is known; Studio archives it without an event of its own. */
const replaced = (id: number) => setQueue((jobs) => jobs.filter((job) => job.id !== id));
/** Reads the queue again where Studio took only some of what it was asked. */
const reread = () => void queryClient.invalidateQueries({ queryKey: keys.queueJobs });

/** Moves waiting jobs together to `position` among the others, sharing out the places they all held. */
export function moveJobs({ ids, position }: { ids: number[]; position: number }): Undo {
  const place = (job: StoreJob) => job.line || Infinity;
  const line = (queryClient.getQueryData<StoreJob[]>(keys.queueJobs) ?? [])
    .filter((job) => job.status === "queued")
    .sort((a, b) => place(a) - place(b) || a.id - b.id);
  const moving = new Set(ids);
  const rest = line.filter((job) => !moving.has(job.id));
  const order = rest.toSpliced(position, 0, ...line.filter((job) => moving.has(job.id)));
  const places = line.every((job) => job.line)
    ? line.map((job) => job.line!)
    : line.map((_, i) => i + 1);
  const next = new Map(order.map((job, i) => [job.id, places[i]!]));
  return changeJobs((job) => {
    const at = next.get(job.id);
    return at === undefined || at === job.line ? job : { ...job, line: at };
  });
}
/** The queued job a submit stands in for until Studio answers, so the tile and queue row show at once. */
const queued = ({ kind, model, provider, request }: StudioRequest<"POST /api/jobs">): StoreJob => {
  const [w, h] = (request.size ?? "").split("x");
  const now = Date.now();
  return {
    createdAt: now,
    groupId: 0,
    id: -now,
    kind,
    model,
    origin: "studio",
    progress: 0,
    prompt: request.prompt,
    provider: provider ?? "radiance",
    requestSummary: {
      aspectRatio: w && h ? `${w}:${h}` : undefined,
      count: request.count ?? undefined,
    },
    results: null,
    retryable: false,
    status: "queued",
    updatedAt: now,
  };
};
const drop = (id: number) =>
  queryClient.setQueryData<StoreJob[]>(keys.queueJobs, (list) =>
    list?.filter((each) => each.id !== id),
  );
export const useSubmit = () =>
  useMutation(() => {
    const base = submitMutation(queryClient);
    return {
      ...base,
      mutationFn: async (
        job: StudioRequest<"POST /api/jobs">,
        context: Parameters<NonNullable<typeof base.mutationFn>>[1],
      ) => {
        const stand = queued(job);
        queryClient.setQueryData<StoreJob[]>(keys.queueJobs, (list) => list && [stand, ...list]);
        // The answer joins through onSuccess, which skips it once the job's events have moved on.
        try {
          return await base.mutationFn!(job, context);
        } finally {
          drop(stand.id);
        }
      },
    };
  });
export const useCancel = () => useRollback(cancelMutation(queryClient));
export const useRetry = control(
  (id: number) => api.request("POST /api/jobs/{id}/retry", { params: { id: String(id) } }),
  (id) => retrying((job) => job.id === id),
  (job, id) => {
    upsertJob(queryClient, job);
    replaced(id);
  },
);
/** Makes a failed cloud video again on the local video model. */
export const useRunLocally = write((id: number) =>
  api.request("POST /api/jobs/{id}/local", { params: { id: String(id) } }),
);
/** Makes a job that ran out of memory again at a smaller size. */
export const useRetrySmaller = write((id: number) =>
  api.request("POST /api/jobs/{id}/smaller", { params: { id: String(id) } }),
);
/** A job Studio refused to retry stays failed, so its reason shows. */
const refusals = (outcomes: QueueRetryOutcome[] | null) => {
  const refused = outcomes?.find((o) => o.error);
  if (refused) reportError(refused.error);
};
export const useRetryFailed = control(
  (_: void) => api.request("POST /api/queue/retry-failed"),
  () => retrying(all),
  (outcomes) => {
    refusals(outcomes);
    for (const { id, job } of outcomes ?? []) {
      if (!job) continue;
      upsertJob(queryClient, job);
      replaced(id);
    }
    if (outcomes?.some((o) => o.error)) reread();
  },
);
export const useClearFailed = control(
  (_: void) => api.request("DELETE /api/queue/failed"),
  () => clearing(all),
);
export const useStopAll = control(
  (_: void) => api.request("POST /api/queue/cancel"),
  () => stopping(all),
);
export const usePauseQueue = control(
  (paused: boolean) => api.request("PUT /api/queue", { body: { paused } }),
  (paused) => changeState(() => ({ paused })),
);
export const usePauseGroup = control(
  ({ group, paused }: { group: number; paused: boolean }) =>
    paused
      ? api.request("POST /api/queue/groups/{group}/pause", {
          params: { group: String(group) },
        })
      : api.request("POST /api/queue/groups/{group}/resume", {
          params: { group: String(group) },
        }),
  ({ group, paused }) =>
    changeState((state) => {
      const others = (state.heldGroups ?? []).filter((id) => id !== group);
      return { heldGroups: paused ? [...others, group] : others };
    }),
);
export const useMove = control(
  (body: { ids: number[]; position: number }) => api.request("PATCH /api/queue/position", { body }),
  moveJobs,
);
export const useSetSpeed = control(
  ({ group, speed }: { group: number; speed: string }) =>
    api.request("PUT /api/queue/groups/{group}/speed", {
      params: { group: String(group) },
      body: { speed },
    }),
  ({ group, speed }) =>
    changeJobs((job) =>
      job.status === "queued" && job.groupId === group
        ? { ...job, speed: speed === "automatic" ? undefined : speed }
        : job,
    ),
);
const group = (
  route:
    | "POST /api/queue/groups/{group}/cancel"
    | "POST /api/queue/groups/{group}/cancel-waiting"
    | "DELETE /api/queue/groups/{group}/failed",
  change: (group: number) => Undo,
) =>
  control(
    (id: number) => api.request<typeof route>(route, { params: { group: String(id) } }),
    change,
  );
export const useGroupStop = group("POST /api/queue/groups/{group}/cancel", (id) =>
  stopping(inGroup(id)),
);
export const useGroupCancelWaiting = group("POST /api/queue/groups/{group}/cancel-waiting", (id) =>
  stopping(inGroup(id), true),
);
export const useGroupRetryFailed = write((id: number) =>
  api
    .request("POST /api/queue/groups/{group}/retry-failed", { params: { group: String(id) } })
    .then(refusals),
);
/** Runs a run's held models again, on the closest working model when `other` is set. */
export const useGroupRetryHeld = write(({ group, other }: { group: number; other: boolean }) =>
  api
    .request("POST /api/queue/groups/{group}/retry-held", {
      params: { group: String(group) },
      body: { switch: other },
    })
    .then(refusals),
);
export const useGroupClearFailed = group("DELETE /api/queue/groups/{group}/failed", (id) =>
  clearing(inGroup(id)),
);
