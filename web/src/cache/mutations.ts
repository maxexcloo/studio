// Optimistic mutations. Each applies its expected result at once and, on failure, puts back the
// item it changed, leaving every other cached item as events have since left it. Media has no
// version to order answers by, so its confirmed state arrives only through its event.
import { mutationOptions, type QueryClient } from "@tanstack/react-query";

import { api } from "../api/client.ts";
import type {
  StoreJob,
  StoreMedia,
  StoreMediaMarksInput,
  StudioRequest,
} from "../api/types.gen.ts";
import { cachedJob, removeJob, upsertJob } from "./jobs.ts";
import { cachedMedia, upsertMedia } from "./media.ts";

export type Verdict = "dislike" | "like" | "neutral";
type MediaFields = Pick<StoreMedia, "deletedAt" | "favourite" | "verdict" | "viewedAt">;
type MediaChange = { id: number; previous?: Partial<MediaFields> };

/** Applies new field values to a cached item and remembers the values they replaced. */
function changeMedia(client: QueryClient, id: number, fields: Partial<MediaFields>): MediaChange {
  const item = cachedMedia(client, id);
  if (!item) return { id };
  const previous = Object.fromEntries(
    Object.keys(fields).map((field) => [field, item[field as keyof MediaFields]]),
  );
  upsertMedia(client, { ...item, ...fields });
  return { id, previous };
}

/** Puts back only the changed fields, on the item as events have since left it. */
function rollBackMedia(client: QueryClient) {
  return (_error: unknown, _variables: unknown, change: MediaChange | undefined) => {
    const item = change?.previous && cachedMedia(client, change.id);
    if (item) upsertMedia(client, { ...item, ...change.previous });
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
      verdict === null ? { id } : changeMedia(client, id, { verdict }),
  });

/** Marks an item favourite or viewed; a favourite is a star kept apart from its verdict. */
export const marksMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, marks }: { id: number; marks: StoreMediaMarksInput }) =>
      api.request("PATCH /api/media/{id}/marks", { body: marks, params: { id: String(id) } }),
    onError: rollBackMedia(client),
    onMutate: ({ id, marks }) =>
      changeMedia(client, id, {
        ...(typeof marks.favourite === "boolean" ? { favourite: marks.favourite } : {}),
        ...(typeof marks.viewed === "boolean"
          ? { viewedAt: marks.viewed ? Date.now() : undefined }
          : {}),
      }),
  });

export const trashMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: (id: number) =>
      api.request("DELETE /api/media/{id}", { params: { id: String(id) } }),
    onError: rollBackMedia(client),
    onMutate: (id) => changeMedia(client, id, { deletedAt: Date.now() }),
  });

export const restoreMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: (id: number) =>
      api.request("POST /api/media/{id}/restore", { params: { id: String(id) } }),
    onError: rollBackMedia(client),
    onMutate: (id) => changeMedia(client, id, { deletedAt: undefined }),
  });

let placeholders = 0;

export const submitMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: (job: StudioRequest<"POST /api/jobs">) =>
      api.request("POST /api/jobs", { body: job }),
    onError: (_error, _job, context: { placeholder: number } | undefined) => {
      if (context) removeJob(client, context.placeholder);
    },
    onMutate: (job) => {
      const now = Date.now();
      const id = --placeholders;
      const placeholder: StoreJob = {
        createdAt: now,
        groupId: id,
        id,
        kind: job.kind,
        model: job.model,
        origin: "composer",
        ...(job.parentId ? { parentId: job.parentId } : {}),
        ...(job.action ? { action: job.action } : {}),
        progress: 0,
        queuePosition: 0,
        resultIds: null,
        retryable: false,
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
    onMutate: (id) => {
      const previous = cachedJob(client, id);
      if (previous) upsertJob(client, { ...previous, status: "cancelling" });
      return { previous };
    },
    onSuccess: (job) => upsertJob(client, job),
  });
