// Legacy's queue data and job actions, still read by the screens not yet on studio-web (gallery,
// Dream, Compare, Settings and the composer). The Status popover's queue is features/shell.
import {
  queryOptions,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback } from "react";

import {
  type QueueCancelAllResponse,
  type QueueResponse,
  queueCursorHeader,
  terminalStatuses,
} from "../../../shared/queue";
import { api, post, request } from "../../api";
import type { QueueJob } from "../../types";
type QueueListing = Omit<QueueResponse, "jobs"> & { jobs: QueueJob[]; changeCursor?: string };
async function getQueue(since?: string): Promise<QueueListing> {
  const response = await request(
    since ? `/api/queue?since=${encodeURIComponent(since)}` : "/api/queue",
  );
  const listing: QueueListing = await response.json();
  return { ...listing, changeCursor: response.headers.get(queueCursorHeader) ?? undefined };
}
export const queueQuery = queryOptions({
  queryKey: ["queue"],
  // A refetch fetches only the jobs changed since the newest it holds and keeps the rest; an
  // invalidation or an unknown job fetches the whole listing.
  queryFn: async ({ client, queryKey }): Promise<QueueListing> => {
    const state = client.getQueryState<QueueListing>(queryKey);
    const held = state?.data;
    if (held?.changeCursor && !state?.isInvalidated) {
      const changes = await getQueue(held.changeCursor);
      const known = new Map([...held.jobs, ...changes.jobs].map((job) => [job.id, job]));
      const jobs = changes.ids?.map((id) => known.get(id));
      if (jobs?.every((job) => job !== undefined)) return { ...changes, jobs };
    }
    return getQueue();
  },
  select: (listing) =>
    listing.queuePositions
      ? {
          ...listing,
          jobs: listing.jobs.map((job) =>
            withQueuePosition(job, listing.queuePositions, listing.queueWorkers?.[job.id]),
          ),
        }
      : listing,
});

export function withQueuePosition(
  job: QueueJob,
  positions: QueueResponse["queuePositions"],
  queueWorker?: string,
) {
  const queuePosition =
    positions && Object.hasOwn(positions, job.id) ? positions[job.id] : undefined;
  return job.queuePosition === queuePosition && job.queueWorker === queueWorker
    ? job
    : { ...job, queuePosition, queueWorker };
}

/** One of the account's jobs, however old: the queue lists only its latest finished ones. */
export const queueJobQuery = (id: string) =>
  queryOptions({
    queryKey: ["queue", id],
    queryFn: () => api<{ job: QueueJob }>(`/api/queue/${encodeURIComponent(id)}`),
  });
export function useQueue() {
  return useQuery(queueQuery);
}
export const queueActionKey = ["queue-action"];
/**
 * An empty `id` acts on the whole queue (`cancel-all`, `clear-failed`, `pause` and the like), or
 * with `set` on that set's work (`move` or `clear-failed`).
 */
type QueueAction = {
  id: string;
  set?: string;
  group?: string;
  action:
    | "cancel"
    | "cancel-waiting"
    | "clear"
    | "move"
    | "cancel-all"
    | "clear-failed"
    | "pause"
    | "resume"
    | "pause-all"
    | "resume-all";
  move?: { beside: string; after: boolean };
};

function queueActionPath({ id, set, group, action }: QueueAction) {
  if (group) return `/api/queue/groups/${encodeURIComponent(group)}/${action}`;
  if (set) return `/api/queue/sets/${encodeURIComponent(set)}/${action}`;
  if (id) return `/api/queue/${encodeURIComponent(id)}/${action}`;
  return `/api/queue/${action}`;
}

export function useQueueAction(jobId?: string) {
  const client = useQueryClient();
  const pending = useIsMutating({
    mutationKey: queueActionKey,
    predicate: (mutation) => {
      const pending = mutation.state.variables as QueueAction & { ids?: string[] };
      return jobId !== undefined && (pending?.id === jobId || !!pending?.ids?.includes(jobId));
    },
  });
  const action = useMutation({
    mutationKey: queueActionKey,
    mutationFn: async (value: QueueAction) => {
      const result = await post<{ job?: QueueJob } & Partial<QueueCancelAllResponse>>(
        queueActionPath(value),
        value.move,
      );
      // Stop All answers per job; one its worker couldn't confirm stopping fails like a row's Stop.
      const unconfirmed = result.outcomes?.find((outcome) => outcome.error);
      if (unconfirmed) throw new Error(unconfirmed.error);
      return result;
    },
    onMutate: async ({ id, action }) => {
      if (action !== "cancel" || !id) return;
      const detail = queueJobQuery(id).queryKey;
      await Promise.all([
        client.cancelQueries({ queryKey: queueQuery.queryKey, exact: true }),
        client.cancelQueries({ queryKey: detail, exact: true }),
      ]);
      const stopping = (job: QueueJob) =>
        job.id === id && !terminalStatuses.has(job.status) && job.status !== "saving"
          ? { ...job, cancelling: true as const, reason: "" }
          : job;
      client.setQueryData<QueueListing>(
        queueQuery.queryKey,
        (listing) => listing && { ...listing, jobs: listing.jobs.map(stopping) },
      );
      client.setQueryData<{ job: QueueJob }>(
        detail,
        (current) => current && { job: stopping(current.job) },
      );
    },
    onSettled: (_result, _error, { set, action }) => {
      return client.invalidateQueries({
        queryKey: queueQuery.queryKey,
        ...(set && action === "clear-failed" && { exact: true }),
      });
    },
  });
  const matching = useCallback(
    (value: QueueAction) => {
      const path = queueActionPath(value);
      return client.isMutating({
        mutationKey: queueActionKey,
        predicate: (mutation) => {
          const pending = mutation.state.variables as QueueAction;
          return pending !== undefined && queueActionPath(pending) === path;
        },
      });
    },
    [client],
  );
  const { mutate, mutateAsync } = action;
  // Stable, so consumers' callbacks keep memoised gallery tiles from rendering.
  return {
    isPending: action.isPending || pending > 0,
    mutate: useCallback(
      (value: QueueAction) => {
        if (!matching(value)) mutate(value);
      },
      [matching, mutate],
    ),
    /** Resolves to the response, or `undefined` when already in flight. */
    mutateAsync: useCallback(
      async (value: QueueAction) => (matching(value) ? undefined : mutateAsync(value)),
      [matching, mutateAsync],
    ),
  };
}
