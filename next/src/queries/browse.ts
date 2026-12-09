import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import type { StudioRoutes } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";

type CivitaiModelQuery = StudioRoutes["GET /api/plugins/civitai/models"]["query"];

/** A Reddit listing path such as `/r/EarthPorn/top?t=week`, paged by `after`. */
export const useRedditListing = (path: () => string) =>
  useInfiniteQuery(() => ({
    queryKey: ["reddit", "listing", path()],
    queryFn: ({ pageParam }) =>
      api.request("GET /api/plugins/reddit/listing", {
        query: { path: path(), ...(pageParam ? { after: pageParam } : {}) },
      }),
    initialPageParam: "",
    getNextPageParam: (last) => last.next || undefined,
  }));
export const useRedditPost = (id: () => string | undefined, comments: () => boolean) =>
  useQuery(() => ({
    queryKey: ["reddit", "post", id()],
    queryFn: () => api.request("GET /api/plugins/reddit/posts/{id}", { params: { id: id()! } }),
    enabled: !!id() && comments(),
  }));
export const useRedditFeeds = () =>
  useQuery(() => ({
    queryKey: ["reddit", "feeds"],
    queryFn: async () => (await api.request("GET /api/plugins/reddit/feeds")).items ?? [],
  }));
export const useSaveFeeds = () =>
  useMutation(() => ({
    mutationFn: (feeds: { id: string; name: string; subreddits: string[] }[]) =>
      api.request("PUT /api/plugins/reddit/feeds", { body: { feeds } }),
    onSuccess: (r) => queryClient.setQueryData(["reddit", "feeds"], r.items ?? []),
  }));
export const useRedditImport = () =>
  useMutation(() => ({
    mutationFn: (v: {
      id: string;
      subreddit: string;
      title: string;
      author: string;
      path: string;
      kind: string;
      index: number;
    }) =>
      api.request("POST /api/plugins/reddit/posts/{id}/import", { params: { id: v.id }, body: v }),
  }));

export const useCivitaiModels = (query: () => CivitaiModelQuery) =>
  useInfiniteQuery(() => ({
    queryKey: ["civitai", "models", query()],
    queryFn: ({ pageParam }) =>
      api.request("GET /api/plugins/civitai/models", {
        query: { ...query(), ...(pageParam ? { cursor: pageParam } : {}) },
      }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor || undefined,
  }));
export const useCivitaiModel = (id: () => number | undefined) =>
  useQuery(() => ({
    queryKey: ["civitai", "model", id()],
    queryFn: () =>
      api.request("GET /api/plugins/civitai/models/{id}", { params: { id: String(id()) } }),
    enabled: id() !== undefined,
  }));
export const useCivitaiMedia = (q: () => string) =>
  useInfiniteQuery(() => ({
    queryKey: ["civitai", "media", q()],
    queryFn: ({ pageParam }) =>
      api.request("GET /api/plugins/civitai/media", {
        query: { ...(q() ? { q: q() } : {}), ...(pageParam ? { cursor: pageParam } : {}) },
      }),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor || undefined,
  }));
export const useCivitaiBookmarks = () =>
  useQuery(() => ({
    queryKey: ["civitai", "bookmarks"],
    queryFn: async () => (await api.request("GET /api/plugins/civitai/bookmarks")).items ?? [],
  }));
export const useCivitaiBookmark = () =>
  useMutation(() => ({
    mutationFn: (v: { id: number; on: boolean }) =>
      api.request(
        v.on
          ? "PUT /api/plugins/civitai/bookmarks/{kind}/{id}"
          : "DELETE /api/plugins/civitai/bookmarks/{kind}/{id}",
        { params: { kind: "model", id: String(v.id) } },
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["civitai", "bookmarks"] }),
  }));
export const useCivitaiImport = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/civitai/media/{id}/import", { params: { id: String(id) } }),
  }));
export const useCivitaiInstall = () =>
  useMutation(() => ({
    mutationFn: (versionId: number) =>
      api.request("POST /api/plugins/civitai/model-versions/{id}/install", {
        params: { id: String(versionId) },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["civitai", "model"] }),
  }));
