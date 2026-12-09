import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  type InfiniteData,
} from "@tanstack/solid-query";
// Gallery data: paged lists per filter, single items, facets and timelines, plus the optimistic
// verdict, marks and trash changes. Events patch every cached list in place, as in studio-web.
import { createSignal } from "solid-js";
import type { StoreGalleryFilterInput, StoreMedia, StoreMediaMarksInput } from "studio-web/types";

import { api } from "../api/client";
import type { Media } from "../api/media";
import { queryClient } from "./client";
import { onEvent } from "./events";
import { keys, type MediaFilter } from "./keys";

type Page = { items: Media[] | null; nextCursor?: string };
export type Verdict = "like" | "dislike" | "neutral";

export const mediaList = (filter: MediaFilter) =>
  infiniteQueryOptions({
    queryKey: keys.media(filter),
    queryFn: ({ pageParam, signal }) =>
      api.request("GET /api/media", {
        query: { ...filter, cursor: pageParam, limit: "100" },
        signal,
      }) as Promise<Page>,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
  });
export const useMediaList = (filter: () => MediaFilter) =>
  useInfiniteQuery(() => mediaList(filter()));

export const useItem = (id: () => number) =>
  useQuery(() => {
    const v = id();
    return queryOptions({
      queryKey: keys.item(v),
      queryFn: () =>
        api.request("GET /api/media/{id}", { params: { id: String(v) } }) as Promise<Media>,
      initialData: () => cachedMedia(v),
    });
  });
export const useVersions = (id: () => number) =>
  useQuery(() => {
    const v = id();
    return {
      queryKey: keys.versions(v),
      queryFn: () =>
        api.request("GET /api/media/{id}/versions", { params: { id: String(v) } }) as Promise<
          Media[] | null
        >,
    };
  });
export const useFacets = (filter: () => MediaFilter) =>
  useQuery(() => {
    const v = filter();
    return {
      queryKey: keys.facets(v),
      queryFn: () => api.request("GET /api/gallery/filters", { query: v }),
      staleTime: 0,
    };
  });
export const useTimeline = (filter: () => MediaFilter) =>
  useQuery(() => {
    const v = filter();
    return {
      queryKey: keys.timeline(v),
      queryFn: () =>
        api.request("GET /api/gallery/timeline", {
          query: { ...v, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
        }),
    };
  });
export const useViews = () =>
  useQuery(() => ({ queryKey: keys.views, queryFn: () => api.request("GET /api/gallery/views") }));
export const useCollections = () =>
  useQuery(() => ({
    queryKey: keys.collections,
    queryFn: () => api.request("GET /api/gallery/collections"),
  }));

/** The cached copy of an item, from whichever list holds it. */
export function cachedMedia(id: number): Media | undefined {
  const single = queryClient.getQueryData<Media>(keys.item(id));
  if (single) return single;
  for (const [, data] of queryClient.getQueriesData<InfiniteData<Page>>({
    queryKey: keys.mediaLists,
  })) {
    for (const page of data?.pages ?? []) {
      const found = page.items?.find((m) => m.id === id);
      if (found) return found;
    }
  }
}

/** Writes an item into every cached list and its own entry; `drop` removes it from lists instead. */
export function upsertMedia(item: Media, drop = false) {
  queryClient.setQueryData(keys.item(item.id), item);
  queryClient.setQueriesData<InfiniteData<Page>>(
    { queryKey: keys.mediaLists },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: drop
            ? (page.items ?? []).filter((m) => m.id !== item.id)
            : (page.items ?? []).map((m) => (m.id === item.id ? { ...m, ...item } : m)),
        })),
      },
  );
}

/** New results go to the top of lists whose filter they plainly match; other lists refetch. */
function insertMedia(item: Media) {
  for (const [key, data] of queryClient.getQueriesData<InfiniteData<Page>>({
    queryKey: keys.mediaLists,
  })) {
    const filter = key[1] as MediaFilter;
    const plain = Object.keys(filter).every(
      (k) => k === "kind" || k === "exclude-disliked" || (k === "sort" && filter.sort === "newest"),
    );
    if (!data || (filter.kind && filter.kind !== item.kind)) continue;
    if (!plain) {
      void queryClient.invalidateQueries({ queryKey: key });
      continue;
    }
    queryClient.setQueryData<InfiniteData<Page>>(key, {
      ...data,
      pages: data.pages.map((p, i) => (i ? p : { ...p, items: [item, ...(p.items ?? [])] })),
    });
  }
  void queryClient.invalidateQueries({ queryKey: ["gallery-timeline"] });
}

onEvent("media.created", insertMedia);
for (const type of ["media.verdict", "media.marked", "media.updated", "media.restored"] as const)
  onEvent(type, (m) => upsertMedia(m));
// Trash lists hold what other lists drop, so they refetch on either change.
const refreshTrash = () =>
  queryClient.invalidateQueries({
    queryKey: keys.mediaLists,
    predicate: (q) => (q.queryKey[1] as MediaFilter | undefined)?.trash === "1",
  });
onEvent("media.deleted", (m) => {
  upsertMedia(m, true);
  void refreshTrash();
});
onEvent("media.restored", () => void queryClient.invalidateQueries({ queryKey: keys.mediaLists }));
onEvent("media.purged", ({ id }) => {
  const m = cachedMedia(id);
  if (m) upsertMedia(m, true);
});

/** Applies a change at once and, if Studio refuses it, puts back only the fields it changed. */
function optimistic(id: number, fields: Partial<StoreMedia>) {
  const item = cachedMedia(id);
  if (!item) return {};
  const previous = Object.fromEntries(
    Object.keys(fields).map((k) => [k, item[k as keyof StoreMedia]]),
  );
  upsertMedia({ ...item, ...fields });
  return { id, previous };
}
const rollBack = (
  _e: unknown,
  _v: unknown,
  change?: { id?: number; previous?: Partial<StoreMedia> },
) => {
  const item = change?.id && cachedMedia(change.id);
  if (item) upsertMedia({ ...item, ...change.previous });
};

export const useVerdict = () =>
  useMutation(() => ({
    mutationFn: ({ id, verdict, issue }: { id: number; verdict: Verdict; issue?: string }) =>
      api.request("PUT /api/media/{id}/verdict", {
        params: { id: String(id) },
        body: { verdict, ...(issue ? { issue } : {}) },
      }),
    onMutate: ({ id, verdict }) => optimistic(id, { verdict }),
    onError: rollBack,
  }));
export const useMarks = () =>
  useMutation(() => ({
    mutationFn: ({ id, marks }: { id: number; marks: StoreMediaMarksInput }) =>
      api.request("PATCH /api/media/{id}/marks", { params: { id: String(id) }, body: marks }),
    onMutate: ({ id, marks }) =>
      optimistic(
        id,
        typeof marks.viewed === "boolean"
          ? { viewedAt: marks.viewed ? Date.now() : undefined }
          : {},
      ),
    onError: rollBack,
  }));
export const useTrash = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/media/{id}", { params: { id: String(id) } }),
    onMutate: (id) => optimistic(id, { deletedAt: Date.now() }),
    onError: rollBack,
  }));
export const useRestore = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/media/{id}/restore", { params: { id: String(id) } }),
  }));
export const useBulk = () =>
  useMutation(() => ({
    mutationFn: ({ action, ids }: { action: string; ids: number[] }) =>
      api.request("POST /api/media/bulk", { body: { action, ids } }),
  }));
export const useRename = () =>
  useMutation(() => ({
    mutationFn: ({ id, title, notes }: { id: number; title?: string; notes?: string }) =>
      api.request("PATCH /api/media/{id}", { params: { id: String(id) }, body: { title, notes } }),
  }));

/**
 * Star and Hide over Studio's verdicts: Star is Like, Hide is Dislike (which drops any star).
 * Each toggles back to neutral.
 */
export function useRating() {
  const verdict = useVerdict();
  return {
    star: (m: Media) =>
      verdict.mutate({ id: m.id, verdict: m.verdict === "like" ? "neutral" : "like" }),
    hide: (m: Media, on = m.verdict !== "dislike") =>
      verdict.mutate({ id: m.id, verdict: on ? "dislike" : "neutral" }),
    report: (m: Media, issue: string) =>
      verdict.mutate({ id: m.id, verdict: m.verdict as Verdict, issue }),
  };
}

export const useDerived = (id: () => number) =>
  useQuery(() => {
    const v = id();
    return {
      queryKey: keys.derived(v),
      queryFn: async () =>
        ((await api.request("GET /api/media/{id}/derived", { params: { id: String(v) } })) ??
          []) as Media[],
    };
  });
export const usePurge = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/media/{id}/purge", { params: { id: String(id) } }),
  }));
/** Creates the item's public share page, or returns the one it has. */
export const shareLink = async (id: number) =>
  (await api.request("POST /api/media/{id}/shares", { params: { id: String(id) } })).url;
export const useSharedItem = (token: () => string) =>
  useQuery(() => {
    const v = token();
    return {
      queryKey: ["share", v],
      queryFn: () => api.request("GET /api/shares/{token}", { params: { token: v } }),
    };
  });
export const useVideoEdit = () =>
  useMutation(() => ({
    mutationFn: ({ id, edit }: { id: number; edit: string }) =>
      api.request("POST /api/media/{id}/video-edit", {
        params: { id: String(id) },
        body: { edit },
      }),
  }));
export const useSaveFrame = () =>
  useMutation(() => ({
    mutationFn: ({ id, at }: { id: number; at: number }) =>
      api.request("POST /api/media/{id}/frames", { params: { id: String(id) }, body: { at } }),
  }));
export const useImportUrl = () =>
  useMutation(() => ({
    mutationFn: (url: string) => api.request("POST /api/media/import/url", { body: { url } }),
  }));
export const useInspect = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/chat/assistant/inspect", {
        body: { mediaId: id, model: "qwen-vl" },
      }),
  }));

const refreshViews = () => queryClient.invalidateQueries({ queryKey: keys.views });
const refreshCollections = () => queryClient.invalidateQueries({ queryKey: keys.collections });
export const useSaveView = () =>
  useMutation(() => ({
    mutationFn: ({
      id,
      name,
      filters,
    }: {
      id?: string;
      name: string;
      filters: StoreGalleryFilterInput;
    }) =>
      id
        ? api.request("PUT /api/gallery/views/{view}", {
            params: { view: id },
            body: { name, filters },
          })
        : api.request("POST /api/gallery/views", { body: { name, filters } }),
    onSuccess: refreshViews,
  }));
export const useDeleteView = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/gallery/views/{view}", { params: { view: id } }),
    onSuccess: refreshViews,
  }));
export const useAddToCollection = () =>
  useMutation(() => ({
    mutationFn: ({
      collection,
      name,
      ids,
    }: {
      collection?: string;
      name?: string;
      ids: number[];
    }) =>
      collection
        ? api.request("POST /api/gallery/collections/{collection}/media", {
            params: { collection },
            body: { ids },
          })
        : api.request("POST /api/gallery/collections", { body: { name: name!, mediaIds: ids } }),
    onSuccess: refreshCollections,
  }));
export const useUpscalers = () =>
  useQuery(() => ({
    queryKey: ["upscalers"],
    queryFn: async () => (await api.request("GET /api/upscale")).engines ?? [],
  }));
export const useUpload = () =>
  useMutation(() => ({
    mutationFn: (files: File[]) => {
      const body = new FormData();
      for (const f of files) body.append("files", f);
      return api.request("POST /api/media/import", { body });
    },
  }));
/** The last new result, so a gallery scrolled down can offer New Results. */
export const [lastCreated, setLastCreated] = createSignal<Media>();
onEvent("media.created", (m) => setLastCreated(m));
