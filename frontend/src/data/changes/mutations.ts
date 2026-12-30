// Optimistic mutations. Each applies its expected result at once and, on failure, puts back the
// item it changed, leaving every other cached item as events have since left it. Media has no
// version to order answers by, so its confirmed state arrives only through its event.
import type { QueryClient, QueryKey } from "@tanstack/query-core";

import { api } from "../../api/client.ts";
import type {
  StoreJob,
  StoreMedia,
  StoreUpscale,
  HttpapiMarksFormInput,
  StudioEvent,
  StudioRequest,
} from "../../api/types.gen.ts";
import { type Pages, patch, queriesUnder, refreshSoon } from "../cache/lists.ts";
import { mutationOptions } from "../cache/options.ts";
import { keys } from "../cache/queries.ts";
import { cachedJob, upsertJob } from "../items/jobs.ts";
import { cachedMedia, upsertMedia, upsertOwnMedia } from "../items/media.ts";
import { applyEvent } from "./events.ts";

export type Verdict = "hide" | "neutral" | "star";
type MediaChange = {
  id: number;
  previous?: Partial<StoreMedia>;
  applied?: Partial<StoreMedia>;
  /** Puts back what this page remembers of the item's verdicts. */
  recall?: () => void;
};

/** Applies new field values to a cached item and remembers the values they replaced. */
function changeMedia(
  client: QueryClient,
  id: number,
  change: (item: StoreMedia) => Partial<StoreMedia>,
  record = upsertMedia,
): MediaChange {
  const item = cachedMedia(client, id);
  if (!item) return { id };
  const applied = change(item);
  const previous = Object.fromEntries(
    Object.keys(applied).map((field) => [field, item[field as keyof StoreMedia]]),
  );
  record(client, { ...item, ...applied });
  return { id, previous, applied };
}

/** Puts back only the changed fields no event has changed since, on the item as events have left it. */
function rollBackMedia(client: QueryClient, record = upsertMedia) {
  return (_error: unknown, _variables: unknown, change: MediaChange | undefined) => {
    change?.recall?.();
    const item = change?.previous && cachedMedia(client, change.id);
    if (!item) return;
    const back = Object.entries(change.previous!).filter(
      ([field]) => item[field as keyof StoreMedia] === change.applied![field as keyof StoreMedia],
    );
    if (back.length) record(client, { ...item, ...Object.fromEntries(back) });
  };
}

/**
 * Settles an accepted change. With the change already shown, its event finds nothing new, so it
 * neither corrects a list reread too early nor rereads the counts; a verdict's event does both.
 */
function confirmMedia(client: QueryClient, id: number) {
  const item = cachedMedia(client, id);
  if (item) applyEvent(client, { type: "media.verdict", payload: item } as StudioEvent);
}

/** The verdict changes made on this page, by item, latest last: what undoing one gives back. */
const rated = new WeakMap<QueryClient, Map<number, { from: string; to: string }[]>>();
function ratingsOf(client: QueryClient, id: number) {
  let all = rated.get(client);
  if (!all) rated.set(client, (all = new Map()));
  let own = all.get(id);
  if (!own) all.set(id, (own = []));
  return own;
}

/** A verdict on an item. Rating an archived one brings it back to the gallery (the server's rule). */
const rating = (item: StoreMedia, verdict: string): Partial<StoreMedia> => ({
  verdict,
  ...(item.review === "archived" && { review: "reviewed" }),
});

/** Rates a cached item at once, as the server's own history of its verdicts will. */
function rateMedia(client: QueryClient, id: number, verdict: Verdict): MediaChange {
  const from = cachedMedia(client, id)?.verdict;
  if (from === undefined || from === verdict) return { id };
  const past = ratingsOf(client, id),
    entry = { from, to: verdict };
  past.push(entry);
  return {
    ...changeMedia(client, id, (item) => rating(item, verdict)),
    recall: () => void (past.includes(entry) && past.splice(past.indexOf(entry), 1)),
  };
}

/** Takes back an item's latest verdict where this page made it; any other is the server's to resolve. */
function unrateMedia(client: QueryClient, id: number): MediaChange {
  const past = ratingsOf(client, id),
    last = past.at(-1);
  if (!last || last.to !== cachedMedia(client, id)?.verdict) return { id };
  past.pop();
  return {
    ...changeMedia(client, id, (item) => rating(item, last.from)),
    recall: () => void past.push(last),
  };
}

/**
 * Takes items out of every list and family at once, before Studio deletes them; returns what puts
 * back those it kept. Each item's own record stays for its event, which reads there what counted it.
 */
function dropMedia(client: QueryClient, ids: number[]) {
  const gone = new Set(ids);
  const without = <T extends { id: number }>(items: T[]) =>
    items.some((item) => gone.has(item.id)) ? items.filter((item) => !gone.has(item.id)) : items;
  for (const id of ids) {
    const item = cachedMedia(client, id);
    if (item) upsertOwnMedia(client, item);
  }
  const changed: QueryKey[] = [];
  const drop = <T>(queryKey: QueryKey, change: (data: T) => T) => {
    const before = client.getQueryData<T>(queryKey);
    if (!before || change(before) === before) return;
    changed.push(queryKey);
    patch(client, queryKey, change);
  };
  for (const { queryKey } of queriesUnder(client, keys.mediaLists))
    drop<Pages<StoreMedia>>(queryKey, (data) => {
      const pages = data.pages.map((page) => {
        const items = page.items && without(page.items);
        return items === page.items ? page : { ...page, items };
      });
      return pages.every((page, i) => page === data.pages[i]) ? data : { ...data, pages };
    });
  for (const { queryKey } of queriesUnder(client, keys.items))
    if (["versions", "derived", "upscales"].includes(queryKey[2] as string))
      drop<{ id: number }[]>(queryKey, without);
  return (kept: Iterable<number>) => {
    const back = [...kept].filter((id) => gone.delete(id));
    if (!back.length) return;
    for (const id of back) {
      // One an event deleted meanwhile has no record left, and stays out.
      const item = client.getQueryData<StoreMedia>(keys.item(id));
      if (item) upsertMedia(client, item);
    }
    // An item whose place only the server knows, or past the loaded end, comes back as these reread.
    for (const queryKey of changed) refreshSoon(client, queryKey, true);
  };
}

/**
 * Shows a bulk action on the items it names at once; returns what puts back those Studio refused.
 * Actions no tile shows, such as marking viewed, wait for their event.
 */
export function applyBulk(client: QueryClient, action: string, ids: number[]) {
  if (action === "delete") return dropMedia(client, ids);
  if (action !== "hide" && action !== "neutral" && action !== "star") return () => {};
  const changes = new Map(ids.map((id) => [id, rateMedia(client, id, action)]));
  const putBack = rollBackMedia(client);
  return (refused: Iterable<number>) => {
    for (const id of refused) putBack(undefined, undefined, changes.get(id));
  };
}

/** Sets a verdict; `null` undoes the latest verdict change, shown at once where this page made it. */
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
      verdict === null ? unrateMedia(client, id) : rateMedia(client, id, verdict),
  });

/**
 * Likes items at once, putting back any Studio refuses. A plain request rather than a mutation, whose
 * pending state would hold back what the page shows next until it lands.
 */
export async function likeMedia(client: QueryClient, ids: number[]) {
  const putBack = applyBulk(client, "star", ids);
  try {
    const results = await api.request("POST /api/media/bulk", { body: { action: "star", ids } });
    putBack((results ?? []).filter((r) => r.error).map((r) => r.id));
  } catch {
    putBack(ids);
  }
}

/** Records what is wrong with an item, which also marks it reviewed and takes off any like. */
export const reportMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, issue }: { id: number; issue: string }) =>
      api.request("POST /api/media/{id}/report", { body: { issue }, params: { id: String(id) } }),
    onError: rollBackMedia(client),
    onMutate: ({ id, issue }) =>
      changeMedia(client, id, (item) => ({
        issue,
        review: "reviewed",
        ...(item.verdict === "star" && { verdict: "neutral" }),
      })),
    onSuccess: (_item, { id }) => confirmMedia(client, id),
  });

/**
 * Marks an item viewed or reviewed. A viewed mark changes only the item's own record: no tile shows
 * it, and patching every list would lay the gallery out again behind the viewer. A review mark moves
 * the item between the views that list by it.
 */
export const marksMutation = (client: QueryClient) => {
  const record = (marks: HttpapiMarksFormInput) => (marks.review ? upsertMedia : upsertOwnMedia);
  return mutationOptions({
    mutationFn: ({ id, marks }: { id: number; marks: HttpapiMarksFormInput }) =>
      api.request("PATCH /api/media/{id}/marks", { body: marks, params: { id: String(id) } }),
    onError: (error, variables, change: MediaChange | undefined) =>
      rollBackMedia(client, record(variables.marks))(error, variables, change),
    onMutate: ({ id, marks }) =>
      changeMedia(
        client,
        id,
        (item) => ({
          ...(typeof marks.viewed === "boolean" && {
            viewedAt: marks.viewed ? (item.viewedAt ?? Date.now()) : undefined,
          }),
          ...(marks.review && { review: marks.review }),
        }),
        record(marks),
      ),
    onSuccess: (_item, { id, marks }) => {
      if (marks.review) confirmMedia(client, id);
    },
  });
};

/** Changes an item's title and notes, leaving out one not given. */
export const renameMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, title, notes }: { id: number; title?: string; notes?: string }) =>
      api.request("PATCH /api/media/{id}", { params: { id: String(id) }, body: { title, notes } }),
    // Title & Notes shows the failure in place.
    meta: { inlineError: true },
    onError: rollBackMedia(client),
    onMutate: ({ id, title, notes }) =>
      changeMedia(client, id, () => ({
        ...(title !== undefined && { title }),
        ...(notes !== undefined && { notes }),
      })),
    onSuccess: (_item, { id }) => confirmMedia(client, id),
  });

/** Shows one of an item's upscales in its place, or the original without one. */
export const showUpscaleMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, upscaleId }: { id: number; upscaleId?: number }) =>
      api.request("PUT /api/media/{id}/upscale", {
        params: { id: String(id) },
        body: { upscaleId: upscaleId ?? null },
      }),
    onError: rollBackMedia(client),
    onMutate: ({ id, upscaleId }): MediaChange => {
      const upscale = client
        .getQueryData<StoreUpscale[] | null>(keys.upscales(id))
        ?.find((each) => each.id === upscaleId);
      // Without its size, the copy can't take the item's place until its event brings it.
      if (upscaleId && !upscale) return { id };
      return changeMedia(client, id, () => ({
        upscaleId,
        upscaleWidth: upscale?.width,
        upscaleHeight: upscale?.height,
      }));
    },
    onSuccess: (_item, { id }) => confirmMedia(client, id),
  });

/** Deletes an item and its files for good. */
export const deleteMutation = (client: QueryClient) =>
  mutationOptions({
    mutationFn: (id: number) =>
      api.request("DELETE /api/media/{id}", { params: { id: String(id) } }),
    onError: (_error, id, putBack: ((kept: Iterable<number>) => void) | undefined) =>
      putBack?.([id]),
    onMutate: (id) => dropMedia(client, [id]),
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
