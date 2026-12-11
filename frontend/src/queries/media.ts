// Gallery data on studio-web's options and optimistic mutations: its sync patches every cached
// list, item and family in place as media events arrive.
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import { createEffect, createSignal } from "solid-js";
import { api } from "studio-web/client";
import {
  cachedMedia as cached,
  marksMutation,
  queries,
  restoreMutation,
  trashMutation,
  reportMutation,
  verdictMutation,
  type MediaFilter,
} from "studio-web/core";
import type { StoreMedia } from "studio-web/types";

import { queryClient, withRollback } from "./client";
import { onEvent } from "./events";
import { useVisionModel } from "./models";

export const useMediaList = (filter: () => MediaFilter) =>
  useInfiniteQuery(() => queries.media(filter()));
/**
 * The chosen items, in the order given, read in full. No IDs answers none at once rather than
 * disabling the query, which would hold its reader in `<Loading>`.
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
  createEffect(
    () => list.hasNextPage && !list.isFetchingNextPage,
    (more) => void (more && list.fetchNextPage()),
  );
  return list;
}
export const useItem = (id: () => number) =>
  useQuery(() => ({ ...queries.item(id()), initialData: () => cachedMedia(id()) }));
export const useVersions = (id: () => number) => useQuery(() => queries.versions(id()));
export const useDerived = (id: () => number) =>
  useQuery(() => ({ ...queries.derived(id()), select: (items) => items ?? [] }));
/** Counts for a changed filter replace the last ones when they land, so the sheet never blanks. */
export const useFacets = (filter: () => MediaFilter) =>
  useQuery(() => ({ ...queries.facets(filter()), placeholderData: keepPreviousData }));
export const useTimeline = (filter: () => MediaFilter) =>
  useQuery(() =>
    queries.timeline({ ...filter(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  );
/** An item by ID: the cached copy, else read from Studio. */
export const fetchItem = (id: number) => queryClient.fetchQuery(queries.item(id));
/** The cached copy of an item, from its own query or whichever list holds it. */
export const cachedMedia = (id: number): StoreMedia | undefined => cached(queryClient, id);

export const useVerdict = () => useMutation(() => withRollback(verdictMutation(queryClient)));
export const useReportMutation = () => useMutation(() => reportMutation());
export const useMarks = () => useMutation(() => withRollback(marksMutation(queryClient)));
export const useTrash = () => useMutation(() => withRollback(trashMutation(queryClient)));
export const useRestore = () => useMutation(() => withRollback(restoreMutation(queryClient)));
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
 * Like and Dislike over Studio's verdicts; Dislike drops any like. Each toggles back to neutral. Report
 * records an issue on its own.
 */
export function useRating() {
  const verdict = useVerdict(),
    report = useReportMutation();
  return {
    star: (m: StoreMedia) =>
      verdict.mutate({ id: m.id, verdict: m.verdict === "star" ? "neutral" : "star" }),
    hide: (m: StoreMedia, on = m.verdict !== "hide") =>
      verdict.mutate({ id: m.id, verdict: on ? "hide" : "neutral" }),
    report: (m: StoreMedia, issue: string) => report.mutate({ id: m.id, issue }),
  };
}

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
export const useImportUrl = () =>
  useMutation(() => ({
    mutationFn: (url: string) => api.request("POST /api/media/import/url", { body: { url } }),
  }));
/** Inspect Image, with the configured vision model; offer it only while `useVisionModel` names one. */
export const useInspect = () => {
  const vision = useVisionModel();
  return useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/chat/assistant/inspect", {
        body: { mediaId: id, model: vision()! },
      }),
  }));
};
export const useUpload = () =>
  useMutation(() => ({
    mutationFn: (files: File[]) => {
      const body = new FormData();
      for (const f of files) body.append("files", f);
      return api.request("POST /api/media/import", { body });
    },
  }));
/** The last new result, so a gallery scrolled down can offer New Results. */
export const [lastCreated, setLastCreated] = createSignal<StoreMedia>();
onEvent("media.created", setLastCreated);
