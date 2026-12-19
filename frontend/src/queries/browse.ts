import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import {
  civitaiKeys,
  civitaiQueries,
  type CivitaiMediaQuery,
  type CivitaiModelQuery,
} from "../data/plugins/civitai/queries";
import {
  redditKeys,
  redditQueries,
  type RedditBookmark,
  type RedditFeed,
  type RedditPost,
} from "../data/plugins/reddit/queries";
import { optimistic, queryClient } from "./client";
import { useObserved, useObservedPages } from "./observed";

/** A Reddit listing path such as `/r/EarthPorn/top?t=week`, paged by `after`. */
export const useRedditListing = (path: () => string, enabled: () => boolean = () => true) =>
  useObservedPages(() => ({ ...redditQueries.listing(path()), enabled: enabled() }));
export const useRedditPost = (
  post: () => { id: string; subreddit?: string } | undefined,
  enabled: () => boolean = () => true,
) =>
  useObserved(() => ({
    ...redditQueries.post(post()?.id ?? "", post()?.subreddit),
    enabled: !!post() && enabled(),
  }));
/** The post a Reddit share link points to, which only Reddit's redirect names. */
export const useResolveShare = () =>
  useMutation(() => ({
    mutationFn: (query: { code: string; subreddit: string }) =>
      api.request("GET /api/plugins/reddit/share", { query }),
  }));
/** The generation metadata a post's image carries, once the image is open. */
export const useRedditMetadata = (path: () => string | undefined) =>
  useObserved(() => ({ ...redditQueries.metadata(path() ?? ""), enabled: !!path() }));
export const useRedditFeeds = () =>
  useObserved(() => ({ ...redditQueries.feeds(), select: (r) => r.items ?? [] }));
/** Saves the account's feeds in the order given, showing them at once. */
export const useSaveFeeds = () => {
  const save = useMutation(() => ({
    mutationFn: (feeds: RedditFeed[]) =>
      api.request("PUT /api/plugins/reddit/feeds", {
        body: { feeds: feeds.map((f) => ({ ...f, subreddits: f.subreddits ?? [] })) },
      }),
    onSuccess: (r) => queryClient.setQueryData(redditKeys.feeds, r),
  }));
  return optimistic(save, (feeds) => {
    const before = queryClient.getQueryData(redditQueries.feeds().queryKey);
    queryClient.setQueryData(redditQueries.feeds().queryKey, { items: feeds });
    return () => queryClient.setQueryData(redditQueries.feeds().queryKey, before);
  });
};
export const useRedditSite = () => useObserved(() => redditQueries.site());
/** Subreddits matching what is typed, kept from the last letters until these answer. */
export const useRedditSubreddits = (q: () => string) =>
  useObserved(() => ({
    ...redditQueries.subreddits(q()),
    enabled: q().length > 1,
    placeholderData: (last) => last,
    select: (r) => r.items ?? [],
  }));
export const useRedditBookmarks = () =>
  useObserved(() => ({ ...redditQueries.bookmarks(), select: (r) => r.items ?? [] }));
const editBookmarks = (edit: (items: RedditBookmark[]) => RedditBookmark[]) => {
  const { queryKey } = redditQueries.bookmarks();
  const before = queryClient.getQueryData(queryKey);
  queryClient.setQueryData(queryKey, { items: edit(before?.items ?? []) });
  return () => queryClient.setQueryData(queryKey, before);
};
const refreshBookmarks = () => queryClient.invalidateQueries({ queryKey: redditKeys.bookmarks });
/** Saves a post to a collection, or a subreddit or user to the lists, showing it at once. */
export const useRedditSave = () =>
  optimistic(
    useMutation(() => ({
      mutationFn: (v: { kind: string; id: string; list?: string; post?: RedditPost }) =>
        api.request("PUT /api/plugins/reddit/bookmarks/{kind}/{id}", {
          params: { kind: v.kind, id: v.id },
          query: v.list ? { list: v.list } : {},
          body: v.post ? { post: { ...v.post, media: v.post.media ?? [] } } : {},
        }),
      onSettled: refreshBookmarks,
    })),
    (v) =>
      editBookmarks((items) => [
        { kind: v.kind, id: v.id, list: v.list ?? "Saved", post: v.post, savedAt: Date.now() },
        ...items.filter(
          (b) => b.kind !== v.kind || b.id !== v.id || b.list !== (v.list ?? "Saved"),
        ),
      ]),
  );
/** Removes a saved post, subreddit or user from one collection, or from all without a name. */
export const useRedditUnsave = () =>
  optimistic(
    useMutation(() => ({
      mutationFn: (v: { kind: string; id: string; list?: string }) =>
        api.request("DELETE /api/plugins/reddit/bookmarks/{kind}/{id}", {
          params: { kind: v.kind, id: v.id },
          query: v.list ? { list: v.list } : {},
          body: {},
        }),
      onSettled: refreshBookmarks,
    })),
    (v) =>
      editBookmarks((items) =>
        items.filter((b) => b.kind !== v.kind || b.id !== v.id || (!!v.list && b.list !== v.list)),
      ),
  );
export const useRenameCollection = () =>
  useMutation(() => ({
    mutationFn: (v: { from: string; name: string }) =>
      api.request("PUT /api/plugins/reddit/collections/{name}", {
        params: { name: v.from },
        body: { name: v.name },
      }),
    onSettled: refreshBookmarks,
  }));
export const useDeleteCollection = () =>
  useMutation(() => ({
    mutationFn: (name: string) =>
      api.request("DELETE /api/plugins/reddit/collections/{name}", { params: { name } }),
    onSettled: refreshBookmarks,
  }));
/** Saves one image or video of a post to Uploads, in the post's run. */
export const importRedditMedia = (p: RedditPost, index: number) => {
  const m = p.media![index]!;
  return api.request("POST /api/plugins/reddit/posts/{id}/import", {
    params: { id: p.id },
    body: {
      index,
      kind: m.kind,
      path: m.path,
      title: p.title,
      author: p.author,
      subreddit: p.subreddit,
    },
  });
};

export const useCivitaiModels = (query: () => CivitaiModelQuery, enabled = () => true) =>
  useInfiniteQuery(() => ({ ...civitaiQueries.models(query()), enabled: enabled() }));
export const useCivitaiSavedModels = (ids: () => number[], enabled = () => true) =>
  useQuery(() => ({
    ...civitaiQueries.savedModels(ids()),
    enabled: enabled() && ids().length > 0,
    select: (r) => r.items ?? [],
  }));
export const useCivitaiModel = (id: () => number | undefined) =>
  useQuery(() => ({ ...civitaiQueries.model(id()!), enabled: id() !== undefined }));
export const useCivitaiMedia = (query: () => CivitaiMediaQuery, enabled = () => true) =>
  useInfiniteQuery(() => ({ ...civitaiQueries.media(query()), enabled: enabled() }));
export const useCivitaiMetadata = (id: () => number) =>
  useQuery(() => civitaiQueries.metadata(id()));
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
