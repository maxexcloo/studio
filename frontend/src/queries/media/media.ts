import { hashKey, type InfiniteData } from "@tanstack/query-core";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import { createEffect, createMemo, createSignal, flush, merge, onCleanup, untrack } from "solid-js";

import { api } from "../../api/client";
import type {
  HttpapiBulkResult,
  HttpapiCollectionMediaFormInput,
  HttpapiMediaPage,
  StoreJobInputInput,
  StoreMedia,
  StoreUpscale,
} from "../../api/types.gen";
import { keys, queries, queueStatuses, type MediaFilter } from "../../data/cache/queries";
import {
  applyBulk,
  deleteMutation,
  likeMedia,
  marksMutation,
  renameMutation,
  reportMutation,
  showUpscaleMutation,
  verdictMutation,
} from "../../data/changes/mutations";
import { cachedMedia as cached, cachedVersions } from "../../data/items/media";
// Gallery data on the data layer's options and optimistic mutations: its sync patches every cached
// list, item and family in place as media events arrive.
import { onAccountReset } from "../../lib/saved/account-reset";
import { onEvent } from "../account/events";
import { batched } from "../client/batch";
import { noop, optimistic, queryClient, shared, useRollback } from "../client/client";
import { useObserved, useObservedPages } from "../client/observed";
import { same } from "../jobs/job-batch";
import { sendUpload } from "../jobs/uploads";

type MediaPages = InfiniteData<HttpapiMediaPage, string | undefined>;
/**
 * Hands the cache's own pages on whole. Every query's selected data is copied for the stores Solid
 * Query keeps, at a cost that grows with the list; a function passes as it is, and is made once for
 * each write.
 */
const whole = (data: MediaPages) => () => data;
const NONE: HttpapiMediaPage[] = [];

/**
 * A gallery list, read page by page. A changed filter shows the last one's items, marked
 * `isPlaceholderData`, until its own arrive. Reading its data or items waits in `<Loading>` for the
 * first page only, and fails into `Errored`; everything else answers at once.
 */
export function useMediaList(filter: () => MediaFilter) {
  const [late, setLate] = createSignal(false);
  const list = useObservedPages(() => {
    late();
    return {
      ...queries.media(filter()),
      placeholderData: keepPreviousData,
      select: whole,
    };
  });
  // Effects first run once their `<Loading>` shows, and the observer takes that run's options for
  // those it was made with. A filter changed before then is given to it again.
  const asked = createMemo(() => hashKey(queries.media(filter()).queryKey));
  const made = untrack(asked);
  let heard = false;
  createEffect(asked, (key) => {
    if (!heard && key !== made) setLate(true);
    heard = true;
  });
  // While a reader waits for the first page, a changed filter reaches the observer only once the
  // wait ends. So the page wanted now is asked for here, and read from the cache as it lands.
  const [landed, setLanded] = createSignal(0, { ownedWrite: true });
  const wanted = () => queries.media(filter());
  const waits = createMemo(() => {
    landed();
    if (!list.isPending) return false;
    const state = queryClient.getQueryState(wanted().queryKey);
    if (state && state.status !== "pending") return false;
    const land = () => void setLanded((n) => n + 1);
    void queryClient.fetchInfiniteQuery(wanted()).then(land, land);
    return true;
  });
  const first = createMemo(
    () => {
      if (waits()) return new Promise<void>(noop);
      const error = list.error ?? queryClient.getQueryState(wanted().queryKey)?.error;
      if (!list.data && error) throw error;
    },
    { lazy: true },
  );
  // Kept apart from the paging state, so a page starting to load lays nothing out again.
  const held = createMemo(() => {
    landed();
    return list.data?.() ?? queryClient.getQueryData<MediaPages>(wanted().queryKey);
  });
  const data = () => {
    const now = held();
    if (!now) first();
    return now;
  };
  const pages = () => data()?.pages ?? NONE;
  const all = createMemo((): StoreMedia[] => pages().flatMap((p) => p.items ?? []), {
    lazy: true,
  });
  const own = {
    get data() {
      return data();
    },
    items: () => all(),
    /** Whether a search of several words lists its best matches first, so not by date. */
    ranked: () => !!pages()[0]?.ranked,
    /** The IDs of what a search found for holding most of its words, which list last. */
    close: () => new Set(pages().flatMap((p) => p.close ?? [])),
  };
  return new Proxy(own as typeof own & Omit<typeof list, "data">, {
    get: (_, key) => Reflect.get(key in own ? own : list, key) as unknown,
  });
}
/**
 * The chosen items, in the order given, read in full. No IDs answers none at once rather than
 * disabling the query, which would hold its reader in `<Loading>`. A list that grows or
 * shrinks shows the items it had until the new ones arrive, holding back what else its reader shows.
 */
export function useItems(ids: () => number[]) {
  const list = useInfiniteQuery(() => {
    const options = queries.media({ id: ids().map(String) });
    return {
      ...options,
      queryFn: ids().length ? options.queryFn : () => ({ items: [] }),
      select: (data) => data.pages.flatMap((page) => page.items ?? []),
    };
  });
  // A page that failed stops the reading rather than retrying it endlessly.
  createEffect(
    () => list.hasNextPage && !list.isFetchingNextPage && !list.isFetchNextPageError,
    (more) => void (more && list.fetchNextPage({ cancelRefetch: false })),
  );
  return list;
}
export const useItem = (id: () => number, enabled?: () => boolean) =>
  useQuery(() => ({
    ...queries.item(id()),
    enabled: enabled ? enabled() : true,
    initialData: () => cachedMedia(id()),
  }));
/**
 * An item for one of many rows on a page, such as a chat's results: the same read as plain signals,
 * which costs a row far less to make than Solid Query's hook. Its `data` never suspends.
 */
export const useShownItem = (id: () => number, enabled: () => boolean) =>
  useObserved(() => ({
    ...queries.item(id()),
    enabled: enabled(),
    initialData: () => cachedMedia(id()),
  }));
/**
 * The chosen items as plain signals, for a reader that must stay as it is while they change, such as
 * one with an open menu: the items it had show until the new ones arrive. Its `data` never suspends.
 */
export function useShownItems(ids: () => number[]) {
  const list = useObservedPages(() => ({
    ...queries.media({ id: ids().map(String) }),
    enabled: ids().length > 0,
    select: (data: InfiniteData<HttpapiMediaPage>) =>
      data.pages.flatMap((page) => page.items ?? []),
    placeholderData: keepPreviousData,
  }));
  createEffect(
    () => list.hasNextPage && !list.isFetchingNextPage && !list.isFetchNextPageError,
    (more) => void (more && list.fetchNextPage({ cancelRefetch: false })),
  );
  return list;
}
/** An item's versions, read once per family as the viewer steps through it. */
export const useVersions = (id: () => number) =>
  useQuery(() => ({
    ...queries.versions(id()),
    initialData: () => cachedVersions(queryClient, id()),
  }));
/** An item's upscaled copies, newest first: the cached list, else read from Studio. */
export const fetchUpscales = (id: number) =>
  queryClient.fetchQuery(queries.upscales(id)).then((list) => list ?? []);
/** An item's upscaled copies, newest first. */
export const useUpscales = (id: () => number, enabled?: () => boolean) =>
  useQuery(() => ({ ...queries.upscales(id()), enabled: enabled ? enabled() : true }));
/**
 * Reads any item's upscaled copies straight from the cache, as menus built for many items at once
 * need, asking for them the first time and again once a new copy lands; readers update as they do.
 */
export function useCachedUpscales() {
  const [changes, setChanges] = createSignal(0, { ownedWrite: true });
  onCleanup(
    queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[2] === "upscales" && event.type !== "observerResultsUpdated")
        setChanges((n) => n + 1);
    }),
  );
  return (id: number): StoreUpscale[] | undefined => {
    changes();
    const options = queries.upscales(id);
    const state = queryClient.getQueryState(options.queryKey);
    if (!state || (state.isInvalidated && state.fetchStatus === "idle"))
      void queryClient.prefetchQuery(options);
    return state?.data === undefined ? undefined : (state.data ?? []);
  };
}
export const useDerived = (id: () => number) =>
  useQuery(() => ({ ...queries.derived(id()), select: (items) => items ?? [] }));
/** Counts for a changed filter replace the last ones when they land, so the sheet never blanks. */
export const useFacets = (filter: () => MediaFilter, enabled: () => boolean = () => true) =>
  useQuery(() => ({
    ...queries.facets(filter()),
    enabled: enabled(),
    placeholderData: keepPreviousData,
  }));
/**
 * A gallery's tags by name, for one with more than the filters list. Read as plain signals, so
 * clearing the search isn't held behind a read that never runs.
 */
export const useTags = (filter: () => MediaFilter, search: () => string) =>
  useObserved(() => ({
    ...queries.tags(filter(), search()),
    enabled: !!search(),
    placeholderData: keepPreviousData,
  }));
/** The gallery's days in the browser's time zone, for the scrubber and day headings. */
export const timelineQuery = (filter: MediaFilter) =>
  queries.timeline({ ...filter, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
export const useWaveform = (id: () => number) => useQuery(() => queries.waveform(id()));
export const usePageCounts = (kind: () => string) =>
  useQuery(
    () => queries.pageCounts(kind()),
    () => queryClient,
  );
export const useTimeline = (filter: () => MediaFilter, enabled: () => boolean = () => true) =>
  useObserved(() => ({ ...timelineQuery(filter()), enabled: enabled() }));
/** An item's original file name, size, prompt history and timing, which only its own read carries. */
export const useDetail = (id: () => number) => useQuery(() => queries.detail(id()));
/** Reads what Details adds to an item ahead of its showing: its file, timing and versions. */
export const warmDetails = (id: number) => {
  void queryClient.prefetchQuery(queries.detail(id));
  if (!cachedVersions(queryClient, id)) void queryClient.prefetchQuery(queries.versions(id));
};
export const fetchDetail = (id: number) => queryClient.fetchQuery(queries.detail(id));
/** An item by ID: the cached copy, else read from Studio. */
export const fetchItem = (id: number) => queryClient.fetchQuery(queries.item(id));
/** Reads items into the cache by ID, those asked for together in as few requests as they take. */
export const readMedia = batched(async (id) => {
  const page = await api.request("GET /api/media", { query: { id, limit: "100" } });
  for (const item of page.items ?? []) queryClient.setQueryData(keys.item(item.id), item);
});
/** The cached copy of an item, from its own query or whichever list holds it. */
export const cachedMedia = (id: number): StoreMedia | undefined => cached(queryClient, id);

const useVerdict = () => useRollback(verdictMutation(queryClient));
const useReportMutation = () => useRollback(reportMutation(queryClient));
export const useMarks = () => useRollback(marksMutation(queryClient));
/** A selection as the requests it takes: items named by ID go a hundred at a time, as many as one may name. */
export function requestsOf(media: HttpapiCollectionMediaFormInput) {
  const ids = media.ids ?? [];
  if (media.query || ids.length <= 100) return [media];
  return Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ({
    ids: ids.slice(i * 100, (i + 1) * 100),
  }));
}
type Bulk = {
  action: string;
  /** The items a selection by query stands for, so it shows on those at once too. Not sent. */
  shown?: number[];
} & HttpapiCollectionMediaFormInput;
/** One action on many items, shown on them at once; those Studio refuses are put back. */
export function useBulk() {
  const bulk = useMutation(
    () => ({
      mutationFn: async ({ action, shown: _shown, ...selection }: Bulk) => {
        const results: HttpapiBulkResult[] = [];
        const parts = requestsOf(selection);
        for (const [i, part] of parts.entries()) {
          try {
            results.push(
              ...((await api.request("POST /api/media/bulk", { body: { action, ...part } })) ?? []),
            );
          } catch (e) {
            if (!i) throw e;
            // The hundreds before it are done, so only the rest failed.
            const error = (e as Error).message;
            const rest = parts.slice(i).flatMap((p) => p.ids ?? []);
            return [...results, ...rest.map((id): HttpapiBulkResult => ({ id, error }))];
          }
        }
        return results;
      },
    }),
    () => queryClient,
  );
  return merge(bulk, {
    mutate: (vars: Bulk) => {
      const ids = vars.ids ?? vars.shown ?? [];
      const putBack = applyBulk(queryClient, vars.action, ids);
      flush();
      return bulk.mutate(vars).then(
        (results) => {
          putBack(results.filter((r) => r.error).map((r) => r.id));
          return results;
        },
        (error: unknown) => {
          putBack(ids);
          throw error;
        },
      );
    },
  });
}
/** Renames at once, keeping the pending state and failure its dialog shows. */
export function useRename() {
  const { onError, onMutate, ...options } = renameMutation(queryClient);
  const rename = useMutation(() => options);
  return merge(rename, {
    mutate: optimistic(rename, (vars: Parameters<typeof rename.mutate>[0]) => {
      const change = onMutate!(vars, undefined as never);
      return (error: Error) => onError!(error, vars, change as never, undefined as never);
    }),
    get error() {
      return rename.error as Error | null;
    },
  });
}
/** Shows one of an item's upscales in its place, or the original without one. */
export const useShowUpscale = () => useRollback(showUpscaleMutation(queryClient));

const ACTIVE_STATUSES = queueStatuses.slice(0, 3);
/** Parent IDs currently being edited, shared once across all grids and menus so non-edit job ticks never wake them. */
const editedParents = shared(() => {
  const queue = useObserved(() => queries.queueJobs());
  const ids = createMemo(
    () =>
      (queue.isSuccess ? queue.data : [])
        .filter((j) => j.action === "edit" && ACTIVE_STATUSES.includes(j.status) && j.parentId)
        .map((j) => j.parentId!),
    { equals: same },
  );
  return createMemo(() => new Set(ids()));
});

/** Whether an edit is making a new version of an item, which its ratings wait for; other jobs make items of their own. */
export function useEdited() {
  const edited = editedParents();
  return (m: StoreMedia) => edited().has(m.id);
}

/**
 * Like and Dislike over Studio's verdicts; Dislike drops any like. Each toggles back to neutral. Report
 * records an issue and takes off any like.
 */
export function useRating() {
  const verdict = useVerdict(),
    report = useReportMutation();
  const held = useEdited();
  return {
    held,
    star: (m: StoreMedia) => {
      if (!held(m))
        verdict.mutate({ id: m.id, verdict: m.verdict === "star" ? "neutral" : "star" });
    },
    hide: (m: StoreMedia) => {
      if (!held(m))
        verdict.mutate({ id: m.id, verdict: m.verdict === "hide" ? "neutral" : "hide" });
    },
    report: (m: StoreMedia, issue: string) => report.mutate({ id: m.id, issue }),
  };
}

/**
 * Likes the pictures being animated the moment Animate is pressed, as Studio does once their videos are
 * queued (`likeAnimated` in internal/queue). A clip being extended and a picture already liked stay as
 * they are. A refusal only puts the like back: queueing the video likes the picture again.
 */
export function likeAnimated(items: StoreMedia[]) {
  const ids = items
    .filter((m) => m.kind === "image" && (cachedMedia(m.id) ?? m).verdict !== "star")
    .map((m) => m.id);
  if (!ids[0]) return;
  for (const part of requestsOf({ ids: [...new Set(ids)] }))
    void likeMedia(queryClient, part.ids ?? []);
  flush();
}
/** Likes the pictures a video request starts from or refers to, but not its end frame or its clips. */
export const likeSources = (kind: string, references: StoreJobInputInput["references"]) =>
  kind === "video" &&
  likeAnimated(
    (references ?? [])
      .filter((r) => ["", "start", "reference"].includes(r.role ?? ""))
      .flatMap((r) => cachedMedia(r.id) ?? []),
  );

/** Deletes an item and its files for good, taking it out of every list at once. */
export const useDelete = () => useRollback(deleteMutation(queryClient));
const [shareChanges, setShareChanges] = createSignal(0, { ownedWrite: true });
queryClient.getQueryCache().subscribe((event) => {
  if (event.query.queryKey[2] === "shares" && event.type !== "observerResultsUpdated")
    setShareChanges((n) => n + 1);
});
/** Whether the item has a public share page; false until known, and the first ask finds out. */
export const hasLinks = (id: number) => {
  shareChanges();
  const options = queries.shares(id);
  const state = queryClient.getQueryState(options.queryKey);
  if (!state || (state.isInvalidated && state.fetchStatus === "idle"))
    void queryClient.prefetchQuery(options);
  return (state?.data?.length ?? 0) > 0;
};
/** Creates the item's public share page, or returns the one it has. */
export const shareLink = async (id: number) => {
  const created = await api.request("POST /api/plugins/shares/media/{id}", {
    params: { id: String(id) },
  });
  queryClient.setQueryData(queries.shares(id).queryKey, (list) => [
    ...(list ?? []).filter((s) => s.id !== created.id),
    { createdAt: created.createdAt, id: created.id, url: created.url },
  ]);
  return created.url;
};
/** Revokes every public share page of the item. */
export const revokeShares = async (id: number) => {
  const shares = (await queryClient.fetchQuery(queries.shares(id))) ?? [];
  await Promise.all(
    shares.map((s) =>
      api.request("DELETE /api/plugins/shares/media/{id}/{share}", {
        params: { id: String(id), share: s.id },
      }),
    ),
  );
  queryClient.setQueryData(queries.shares(id).queryKey, []);
};
export const useImportUrl = () =>
  useMutation(() => ({
    mutationFn: (url: string) => api.request("POST /api/media/import/url", { body: { url } }),
  }));
/** Inspect Image, with the assistant's vision model; offer it only while `useReadsImages` says one reads images. */
export const useInspect = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/assistant/inspect", { body: { mediaId: id } }),
  }));
/** Where in a picture the fault a person names is, and what that part should show, from the same model. */
export const findFault = (mediaId: number, fault: string, signal: AbortSignal) =>
  api.request("POST /api/assistant/inspect", { body: { mediaId, fault }, signal });
const importRoute = "POST /api/media/import";
/** Uploads files into the gallery; `listed` ones show their progress and any failure in Activity. */
export const useUpload = (listed = false) =>
  useMutation(() => ({
    meta: { inlineError: listed },
    mutationFn: (files: File[]) => {
      const body = new FormData();
      for (const f of files) body.append("files", f);
      return listed
        ? sendUpload(
            importRoute,
            api.url(importRoute),
            body,
            files.length === 1 ? files[0]!.name : `${files.length} Files`,
          )
        : api.request(importRoute, { body });
    },
  }));
/** The last new result, so a gallery scrolled down can offer New Results. */
export const [lastCreated, setLastCreated] = createSignal<StoreMedia>();
onEvent("media.created", setLastCreated);
/** The last deleted item's ID, so an open viewer can move off it. */
export const [lastDeleted, setLastDeleted] = createSignal<number>();
onEvent("media.deleted", ({ id }) => setLastDeleted(id));
/** The items deleted during this visit, one at a time or many, which what was imported checks against. */
export const [deleted, setDeleted] = createSignal<ReadonlySet<number>>(new Set());
const gone = (ids: number[]) => setDeleted((all) => new Set([...all, ...ids]));
onEvent("media.deleted", ({ id }) => gone([id]));
onEvent("gallery.purged", ({ ids }) => gone(ids ?? []));
onAccountReset(() => {
  setLastCreated(undefined);
  setLastDeleted(undefined);
  setDeleted(new Set<number>());
});
