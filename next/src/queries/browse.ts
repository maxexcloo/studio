import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import {
  civitaiKeys,
  civitaiQueries,
  type CivitaiMediaQuery,
  type CivitaiModelQuery,
} from "studio-web/civitai";
import { api } from "studio-web/client";
import { redditKeys, redditQueries } from "studio-web/reddit";

import { queryClient } from "./client";

/** A Reddit listing path such as `/r/EarthPorn/top?t=week`, paged by `after`. */
export const useRedditListing = (path: () => string) =>
  useInfiniteQuery(() => redditQueries.listing(path()));
export const useRedditPost = (id: () => string | undefined, comments: () => boolean) =>
  useQuery(() => ({ ...redditQueries.post(id()!), enabled: !!id() && comments() }));
export const useRedditFeeds = () =>
  useQuery(() => ({ ...redditQueries.feeds(), select: (r) => r.items ?? [] }));
export const useSaveFeeds = () =>
  useMutation(() => ({
    mutationFn: (feeds: { id: string; name: string; subreddits: string[] }[]) =>
      api.request("PUT /api/plugins/reddit/feeds", { body: { feeds } }),
    onSuccess: (r) => queryClient.setQueryData(redditKeys.feeds, r),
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
  useInfiniteQuery(() => civitaiQueries.models(query()));
export const useCivitaiModel = (id: () => number | undefined) =>
  useQuery(() => ({ ...civitaiQueries.model(id()!), enabled: id() !== undefined }));
export const useCivitaiMedia = (query: () => CivitaiMediaQuery) =>
  useInfiniteQuery(() => civitaiQueries.media(query()));
export const useCivitaiEnums = () =>
  useQuery(() => ({ ...civitaiQueries.enums(), select: (r) => r.baseModels ?? [] }));
export const useCivitaiPages = () =>
  useQuery(() => ({ ...civitaiQueries.pages(), select: (r) => r.items ?? [] }));
export const useSaveCivitaiPage = () =>
  useMutation(() => ({
    mutationFn: (v: { id: string; name: string; path: string }) =>
      api.request("PUT /api/plugins/civitai/pages/{id}", {
        params: { id: v.id },
        body: { name: v.name, path: v.path },
      }),
    onSuccess: (r) => queryClient.setQueryData(civitaiKeys.pages, r),
  }));
export const useDeleteCivitaiPage = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/civitai/pages/{id}", { params: { id } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: civitaiKeys.pages }),
  }));
export const useCivitaiBookmarks = () =>
  useQuery(() => ({ ...civitaiQueries.bookmarks(), select: (r) => r.items ?? [] }));
export const useCivitaiBookmark = () =>
  useMutation(() => ({
    mutationFn: (v: { id: number; on: boolean }) =>
      api.request(
        v.on
          ? "PUT /api/plugins/civitai/bookmarks/{kind}/{id}"
          : "DELETE /api/plugins/civitai/bookmarks/{kind}/{id}",
        { params: { kind: "model", id: String(v.id) } },
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: civitaiKeys.bookmarks }),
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
    onSuccess: () => queryClient.invalidateQueries({ queryKey: civitaiKeys.all }),
  }));
