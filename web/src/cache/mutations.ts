// Optimistic mutations. Each applies its expected result at once and, on failure, puts back the
// item it changed, leaving every other cached item as events have since left it. Media has no
// version to order answers by, so its confirmed state arrives only through its event.
import { mutationOptions, type QueryClient } from "@tanstack/react-query";

import { api } from "../api/client.ts";
import type { StoreJob, StoreMedia, StudioRequest } from "../api/types.gen.ts";
import { cachedJob, removeJob, upsertJob } from "./jobs.ts";
import { cachedMedia, upsertMedia } from "./media.ts";
import { keys } from "./queries.ts";

export type Verdict = "dislike" | "like" | "neutral";
type MediaChange = { previous: StoreMedia | undefined };

async function changeMedia(
  client: QueryClient,
  id: number,
  change: (item: StoreMedia) => StoreMedia,
) {
  await client.cancelQueries({ exact: true, queryKey: keys.item(id) });
  const previous = cachedMedia(client, id);
  if (previous) upsertMedia(client, change(previous));
  return { previous };
}

function rollBackMedia(client: QueryClient) {
  return (_error: unknown, _variables: unknown, context: MediaChange | undefined) => {
    if (context?.previous) upsertMedia(client, context.previous);
  };
}

/** Sets a verdict; `null` undoes the latest verdict change, which only the server can resolve. */
export const verdictMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, verdict }: { id: number; verdict: Verdict | null }) => {
      const params = { id: String(id) };
      return verdict === null
        ? api.request("DELETE /api/media/{id}/verdict", { params })
        : api.request("PUT /api/media/{id}/verdict", { body: { verdict }, params });
    },
    onError: rollBackMedia(client),
    onMutate: ({ id, verdict }) =>
      verdict === null
        ? { previous: undefined }
        : changeMedia(client, id, (item) => ({ ...item, verdict })),
  });

/** A favourite is a "like" verdict; favouriting a favourite clears it. */
export const favouriteVerdict = (item: StoreMedia): Verdict =>
  item.verdict === "like" ? "neutral" : "like";

export const trashMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: (id: number) =>
      api.request("DELETE /api/media/{id}", { params: { id: String(id) } }),
    onError: rollBackMedia(client),
    onMutate: (id) => changeMedia(client, id, (item) => ({ ...item, deletedAt: Date.now() })),
  });

export const restoreMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: (id: number) =>
      api.request("POST /api/media/{id}/restore", { params: { id: String(id) } }),
    onError: rollBackMedia(client),
    onMutate: (id) => changeMedia(client, id, ({ deletedAt: _, ...item }) => item),
  });

let placeholders = 0;

export const submitMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: (job: StudioRequest<"POST /api/jobs">) =>
      api.request("POST /api/jobs", { body: job }),
    onError: (_error, _job, context: { placeholder: number } | undefined) => {
      if (context) removeJob(client, context.placeholder);
    },
    onMutate: async (job) => {
      await client.cancelQueries({ exact: true, queryKey: keys.jobs });
      const now = Date.now();
      const placeholder: StoreJob = {
        createdAt: now,
        id: --placeholders,
        kind: job.kind,
        model: job.model,
        ...(job.parentId ? { parentId: job.parentId } : {}),
        progress: 0,
        resultIds: null,
        status: "submitting",
        updatedAt: now,
      };
      upsertJob(client, placeholder);
      return { placeholder: placeholder.id };
    },
    onSuccess: (job, _variables, context) => {
      removeJob(client, context.placeholder);
      upsertJob(client, job);
    },
  });

export const cancelMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: (id: number) =>
      api.request("DELETE /api/jobs/{id}", { params: { id: String(id) } }),
    onError: (_error, _id, context: { previous: StoreJob | undefined } | undefined) => {
      if (context?.previous) upsertJob(client, context.previous);
    },
    onMutate: async (id) => {
      await client.cancelQueries({ exact: true, queryKey: keys.job(id) });
      const previous = cachedJob(client, id);
      if (previous) upsertJob(client, { ...previous, status: "cancelling" });
      return { previous };
    },
    onSuccess: (job) => upsertJob(client, job),
  });
