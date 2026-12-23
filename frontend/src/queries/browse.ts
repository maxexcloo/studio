import { type InfiniteData, useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { CivitaiMediaPage, StudioResponse } from "../api/types.gen";
import {
  civitaiKeys,
  civitaiQueries,
  type CivitaiBookmarkEditInput,
  type CivitaiItem,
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
import { optimistic, queryClient, useRollback } from "./client";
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
export const importRedditMedia = async (p: RedditPost, index: number) => {
  const m = p.media![index]!;
  // A gallery's captions are on the post's own page, which a listing leaves out.
  const detail =
    p.media!.length > 1 && m.caption === undefined
      ? await queryClient.fetchQuery(redditQueries.post(p.id, p.subreddit)).catch(() => undefined)
      : undefined;
  return api.request("POST /api/plugins/reddit/posts/{id}/import", {
    params: { id: p.id },
    body: {
      index,
      kind: m.kind,
      path: m.path,
      title: p.title,
      author: p.author,
      subreddit: p.subreddit,
      caption: m.caption ?? detail?.post?.media?.[index]?.caption ?? "",
    },
  });
};

/** Records read by ID, whatever listing they came from. */
export const useCivitaiSavedModels = (ids: () => number[], enabled = () => true) =>
  useQuery(() => ({
    ...civitaiQueries.savedModels(ids()),
    enabled: enabled() && ids().length > 0,
  }));
/** The models this Studio has, of the kinds and base models a listing asks for; read without holding the listing. */
export const useCivitaiOwnedModels = (
  ids: () => number[],
  only: () => Pick<CivitaiModelQuery, "baseModel" | "kind" | "rating">,
  enabled: () => boolean,
) =>
  useObserved(() => ({
    ...civitaiQueries.savedModels(ids(), only()),
    enabled: enabled() && ids().length > 0,
  }));
export const useCivitaiSavedMedia = (ids: () => number[], enabled = () => true) =>
  useQuery(() => ({
    ...civitaiQueries.savedMedia(ids()),
    enabled: enabled() && ids().length > 0,
  }));
/** The models an item was made with, by version ID or file hash. */
export const useCivitaiResources = (refs: () => { versions: string[]; hashes: string[] }) =>
  useQuery(() => ({
    ...civitaiQueries.resources(refs().versions, refs().hashes),
    enabled: refs().versions.length + refs().hashes.length > 0,
    select: (r) => r.items ?? [],
  }));
export const useCivitaiModel = (id: () => number | undefined) =>
  useQuery(() => ({ ...civitaiQueries.model(id()!), enabled: id() !== undefined }));
/** A listing of Civitai's, or with `creators` the newest of each of those. */
export const useCivitaiMedia = (
  query: () => CivitaiMediaQuery,
  enabled = () => true,
  creators: () => string[] | undefined = () => undefined,
) =>
  useObservedPages(() => ({
    // One shape for both, as the key alone differs.
    ...(creators()
      ? (civitaiQueries.followedMedia(creators()!, query()) as ReturnType<
          typeof civitaiQueries.media
        >)
      : civitaiQueries.media(query())),
    enabled: enabled(),
  }));
export const useCivitaiModels = (
  query: () => CivitaiModelQuery,
  enabled = () => true,
  creators: () => string[] | undefined = () => undefined,
) =>
  useObservedPages(() => ({
    // One shape for both, as the key alone differs.
    ...(creators()
      ? (civitaiQueries.followedModels(creators()!, query()) as ReturnType<
          typeof civitaiQueries.models
        >)
      : civitaiQueries.models(query())),
    enabled: enabled(),
  }));
/** The creators the account follows on Civitai, kept by Studio. */
export const useCivitaiFollows = () =>
  useObserved(() => ({ ...civitaiQueries.follows(), select: (r) => r.items ?? [] }));
/** A model's, image's or video's comments on Civitai. */
export const useCivitaiComments = (kind: "model" | "media", id: () => number) =>
  useObservedPages(() => civitaiQueries.comments(kind, id()));
/** The metadata in an image's own file, read only when its listing names no prompt. */
export const useCivitaiMetadata = (id: () => number, enabled: () => boolean = () => true) =>
  useQuery(() => ({ ...civitaiQueries.metadata(id()), enabled: enabled() }));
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
/** What the account saved, newest first, by kind: a model and an image can share an ID. */
export const useCivitaiBookmarks = () =>
  useQuery(() => ({
    ...civitaiQueries.bookmarks(),
    select: (r) => ({
      models: (r.items ?? []).filter((b) => b.kind === "model"),
      media: (r.items ?? []).filter((b) => b.kind === "media"),
      lists: r.lists ?? [],
    }),
  }));
/** Saves, removes or lists items together; `add` with `from` moves them between lists. */
export type CivitaiBookmarkChange = {
  items: CivitaiBookmarkEditInput[];
  remove?: boolean;
  add?: number;
  from?: number;
};
const key = (b: { kind: string; id: number }) => `${b.kind}:${b.id}`;
type Bookmarks = StudioResponse<"GET /api/plugins/civitai/bookmarks">;
/** The bookmarks as a change leaves them, shown before Studio answers. */
function changed(now: Bookmarks, change: CivitaiBookmarkChange, at: number): Bookmarks {
  const edits = new Map(change.items.map((i) => [key(i), i]));
  const have = now.items ?? [];
  if (change.remove) return { ...now, items: have.filter((b) => !edits.has(key(b))) };
  const known = new Set(have.map(key));
  const fresh = change.items
    .filter((i) => !known.has(key(i)))
    .map((i) => ({ kind: i.kind, id: i.id, savedAt: at, lists: [] as number[] }));
  return {
    ...now,
    items: [...fresh, ...have].map((b) => {
      const edit = edits.get(key(b));
      if (!edit) return b;
      const lists = new Set(edit.lists ?? b.lists ?? []);
      if (change.from) lists.delete(change.from);
      if (change.add) lists.add(change.add);
      return { ...b, note: edit.note ?? ("note" in b ? b.note : undefined), lists: [...lists] };
    }),
  };
}
export const useCivitaiBookmark = () =>
  useRollback({
    mutationFn: (change: CivitaiBookmarkChange) =>
      api.request("POST /api/plugins/civitai/bookmarks", { body: change }),
    onMutate: (change) => {
      const before = queryClient.getQueryData<Bookmarks>(civitaiKeys.bookmarks);
      if (before)
        queryClient.setQueryData(civitaiKeys.bookmarks, changed(before, change, Date.now()));
      return before;
    },
    onError: (_error, _change, before) =>
      void queryClient.setQueryData(civitaiKeys.bookmarks, before),
    onSettled: () => queryClient.invalidateQueries({ queryKey: civitaiKeys.bookmarks }),
  });
const relist = () => queryClient.invalidateQueries({ queryKey: civitaiKeys.bookmarks });
/** Makes a list, or renames the one with `id`. */
export const useSaveCivitaiList = () =>
  useMutation(() => ({
    mutationFn: (v: { id?: number; name: string }) =>
      v.id === undefined
        ? api.request("POST /api/plugins/civitai/lists", { body: { name: v.name } })
        : api.request("PUT /api/plugins/civitai/lists/{id}", {
            params: { id: String(v.id) },
            body: { name: v.name },
          }),
    onSettled: relist,
  }));
export const useDeleteCivitaiList = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/civitai/lists/{id}", { params: { id: String(id) } }),
    onSettled: relist,
  }));
export const useCivitaiSync = () => useQuery(() => civitaiQueries.sync());
/** Keeps the account's Civitai API key and starts a sync, then calls `done`. */
export const useConnectCivitai = (done: () => void) =>
  useMutation(() => ({
    mutationFn: (key: string) => api.request("PUT /api/plugins/civitai/sync", { body: { key } }),
    // The key leaves the mutation cache with the form.
    gcTime: 0,
    meta: { inlineError: true },
    onSuccess: (status) => {
      queryClient.setQueryData(civitaiKeys.sync, status);
      done();
    },
  }));
export const useSyncCivitai = () =>
  useMutation(() => ({ mutationFn: () => api.request("POST /api/plugins/civitai/sync") }));
export const useDisconnectCivitai = () =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/plugins/civitai/sync"),
    onSuccess: () => void queryClient.setQueryData(civitaiKeys.sync, { syncing: false }),
  }));
/** Marks an item imported in every listing on hand, so none asks Civitai again for it. */
function markImported(id: number, mediaId: number) {
  const mark = (i: CivitaiItem) => (i.id === id ? { ...i, mediaId } : i);
  queryClient.setQueriesData<InfiniteData<CivitaiMediaPage>>(
    { queryKey: [...civitaiKeys.all, "media"] },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((p) => ({ ...p, items: (p.items ?? []).map(mark) })),
      },
  );
  queryClient.setQueriesData<CivitaiItem[]>(
    { queryKey: [...civitaiKeys.all, "saved", "media"] },
    (items) => items?.map(mark),
  );
}
/** Saves an image or video to Uploads. */
export const importCivitaiMedia = async (id: number) => {
  const saved = await api.request("POST /api/plugins/civitai/media/{id}/import", {
    params: { id: String(id) },
  });
  markImported(id, saved.id);
  return saved;
};
/** Installs a LoRA version; `replaces` names the Library record it updates, which moves to it. */
export const useCivitaiInstall = () =>
  useMutation(() => ({
    mutationFn: (version: number | { id: number; replaces: string }) =>
      api.request("POST /api/plugins/civitai/model-versions/{id}/install", {
        params: { id: String(typeof version === "number" ? version : version.id) },
        query: typeof version === "number" ? {} : { replaces: version.replaces },
      }),
  }));
