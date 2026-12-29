// Optimistic mutations. Each applies its expected result at once and, on failure, puts back the
// item it changed, leaving every other cached item as events have since left it. Media has no
// version to order answers by, so its confirmed state arrives only through its event.
import { type QueryClient } from "@tanstack/query-core";

import { api } from "../../api/client.ts";
import type {
  StoreJob,
  StoreMedia,
  HttpapiMarksFormInput,
  StudioRequest,
} from "../../api/types.gen.ts";
import { cachedJob, upsertJob } from "./jobs.ts";
import { cachedMedia, upsertMedia, upsertOwnMedia } from "./media.ts";
import { mutationOptions } from "./options.ts";
import { keys } from "./queries.ts";

export type Verdict = "hide" | "neutral" | "star";
type MediaFields = Pick<StoreMedia, "verdict">;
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

/**
 * Likes items at once, putting back any Studio refuses. A plain request rather than a mutation, whose
 * pending state would hold back what the page shows next until it lands.
 */
export async function likeMedia(client: QueryClient, ids: number[]) {
  const changes = ids.map((id) => changeMedia(client, id, { verdict: "star" }));
  const putBack = rollBackMedia(client);
  try {
    const results = await api.request("POST /api/media/bulk", { body: { action: "star", ids } });
    const refused = new Set(results?.filter((r) => r.error).map((r) => r.id));
    for (const change of changes) if (refused.has(change.id)) putBack(undefined, undefined, change);
  } catch (error) {
    for (const change of changes) putBack(error, undefined, change);
  }
}

/** Records what is wrong with an item, which also marks it reviewed and takes off any like. */
export const reportMutation = () =>
  mutationOptions({
    mutationFn: ({ id, issue }: { id: number; issue: string }) =>
      api.request("POST /api/media/{id}/report", { body: { issue }, params: { id: String(id) } }),
  });

/**
 * Marks an item viewed or reviewed. A viewed mark changes only the item's own record: no tile shows
 * it, and patching every list would lay the gallery out again behind the viewer.
 */
export const marksMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, marks }: { id: number; marks: HttpapiMarksFormInput }) =>
      api.request("PATCH /api/media/{id}/marks", { body: marks, params: { id: String(id) } }),
    onError: (_error, { id }, change: { before?: StoreMedia } | undefined) => {
      const item = client.getQueryData<StoreMedia>(keys.item(id));
      if (item && change?.before)
        upsertOwnMedia(client, { ...item, viewedAt: change.before.viewedAt });
    },
    onMutate: ({ id, marks }) => {
      const before = cachedMedia(client, id);
      if (!before || typeof marks.viewed !== "boolean") return {};
      upsertOwnMedia(client, { ...before, viewedAt: marks.viewed ? Date.now() : undefined });
      return { before };
    },
  });

export const submitMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: (job: StudioRequest<"POST /api/jobs">) =>
      api.request("POST /api/jobs", { body: job }),
    onSuccess: (job) => upsertJob(client, job),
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
