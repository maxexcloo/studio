import { type InfiniteData, useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type {
  CivitaiBookmarkEditInput,
  CivitaiItem,
  CivitaiMediaPage,
  CivitaiPost,
  CivitaiSavedPlace,
  LibraryFileListing,
  StudioRequest,
  StudioResponse,
} from "../../api/types.gen";
import { libraryKeys, withDownload } from "../../data/library/library-keys";
import { onEvent } from "../../queries/account/events";
import { queryClient, useRollback } from "../../queries/client/client";
import { useObserved, useObservedPages } from "../../queries/client/observed";
import {
  civitaiKeys,
  type CivitaiMediaQuery,
  type CivitaiModelQuery,
  civitaiQueries,
} from "./cache";

export type { CivitaiItem, CivitaiSavedPlace };

/**
 * Records read by ID, whatever listing they came from. Read as plain signals, so a list that keeps the
 * last ones isn't held once none are left to read.
 */
export const useCivitaiSavedModels = (ids: () => number[], enabled = () => true) =>
  useObserved(() => ({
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
  useObserved(() => ({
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
/** A listing of Civitai's, or with `creators` those of each joined in its sort. */
export const useCivitaiMedia = (
  query: () => CivitaiMediaQuery,
  enabled = () => true,
  creators: () => string[] | undefined = () => undefined,
) =>
  useObservedPages(() => ({
    // One shape for both, as the key alone differs.
    ...(creators()
      ? (civitaiQueries.followedMedia(creators()!, query()) as unknown as ReturnType<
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
      ? (civitaiQueries.followedModels(creators()!, query()) as unknown as ReturnType<
          typeof civitaiQueries.models
        >)
      : civitaiQueries.models(query())),
    enabled: enabled(),
  }));
/** The creators the account follows and the models and searches it saved, kept by Studio. */
export const useCivitaiPlaces = () =>
  useObserved(() => ({ ...civitaiQueries.places(), select: (r) => r.items ?? [] }));
/** A model's, image's or video's comments on Civitai. */
export const useCivitaiComments = (kind: "model" | "media", id: () => number) =>
  useObservedPages(() => civitaiQueries.comments(kind, id()));
/** All that is known of how an image or video was made, beyond what its listing says. */
export const useCivitaiMetadata = (id: () => number, enabled: () => boolean = () => true) =>
  useQuery(() => ({ ...civitaiQueries.metadata(id()), enabled: enabled() }));
/** The images and videos of the post `id` names, where it names one. */
export const useCivitaiPost = (id: () => number | undefined) =>
  useQuery(() => ({ ...civitaiQueries.post(id() ?? 0), enabled: !!id() }));
/** The creator whose place is open, where one is. */
export const useCivitaiCreator = (name: () => string | undefined) =>
  useObserved(() => ({ ...civitaiQueries.creator(name() ?? ""), enabled: !!name(), retry: false }));
export const useCivitaiEnums = () =>
  useQuery(() => ({ ...civitaiQueries.enums(), select: (r) => r.baseModels ?? [] }));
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
/** Changes an item in every listing on hand, so none asks Civitai again for it. */
function patchItems(mark: (i: CivitaiItem) => CivitaiItem) {
  queryClient.setQueriesData<InfiniteData<CivitaiMediaPage>>(
    { queryKey: civitaiKeys.mediaLists },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((p) => ({ ...p, items: (p.items ?? []).map(mark) })),
      },
  );
  queryClient.setQueriesData<CivitaiItem[]>({ queryKey: civitaiKeys.savedMedia }, (items) =>
    items?.map(mark),
  );
}
const forget = (ids: number[]) =>
  patchItems((i) => (i.mediaId && ids.includes(i.mediaId) ? { ...i, mediaId: undefined } : i));
onEvent("media.deleted", ({ id }) => forget([id]));
onEvent("gallery.purged", ({ ids }) => forget(ids ?? []));
/** Saves an image or video to Uploads. */
export const importCivitaiMedia = async (id: number) => {
  const saved = await api.request("POST /api/plugins/civitai/media/{id}/import", {
    params: { id: String(id) },
  });
  patchItems((i) => (i.id === id ? { ...i, mediaId: saved.id } : i));
  return saved;
};
/** Installs a LoRA version; `replaces` names the Library record it updates, which moves to it. */
/** The runs waiting for the LoRAs they need to install. */
export const useCivitaiRuns = (enabled: () => boolean) =>
  useQuery(() => ({
    ...civitaiQueries.runs(),
    enabled: enabled(),
    select: (r) => r.items ?? [],
  }));
/** Installs the LoRAs a run lacks and queues it once they land. */
export const useCivitaiRunWhenReady = () =>
  useMutation(() => ({
    mutationFn: (body: StudioRequest<"POST /api/plugins/civitai/runs">) =>
      api.request("POST /api/plugins/civitai/runs", { body }),
    onSuccess: (list) => queryClient.setQueryData(civitaiKeys.runs, list),
  }));
export const useCancelCivitaiRun = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/civitai/runs/{id}", { params: { id: String(id) } }),
    onSuccess: (list) => queryClient.setQueryData(civitaiKeys.runs, list),
  }));
export const useCivitaiPostCheck = (ids: () => number[]) =>
  useObserved(() => civitaiQueries.postCheck(ids()));
type Posts = StudioResponse<"GET /api/plugins/civitai/posts">;
/** Puts a post as Studio answered it among the others, without the one it replaces. */
const keepPost = (post: CivitaiPost) =>
  queryClient.setQueryData<Posts>(civitaiKeys.posts, (now) => ({
    items: [post, ...(now?.items ?? []).filter((p) => p.id !== post.id && p.state !== "failed")],
  }));
const repost = () => queryClient.invalidateQueries({ queryKey: civitaiKeys.posts, exact: true });
/** Starts a draft on Civitai, which goes on after it answers; the post says how that ends. */
export const useMakeCivitaiDraft = () =>
  useMutation(() => ({
    mutationFn: (body: StudioRequest<"POST /api/plugins/civitai/posts">) =>
      api.request("POST /api/plugins/civitai/posts", { body }),
    meta: { inlineError: true },
    onSuccess: keepPost,
    onSettled: () => void repost(),
  }));
const onPost = (id: number) => ({ params: { id: String(id) } });
/** Brings a post into line with Civitai, or looks again for one Studio is unsure of. */
export const useRefreshCivitaiPost = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/civitai/posts/{id}/refresh", onPost(id)),
    meta: { inlineError: true },
    onSettled: () => void repost(),
  }));
export const usePublishCivitaiPost = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/civitai/posts/{id}/publish", onPost(id)),
    meta: { inlineError: true },
    onSettled: () => void repost(),
  }));
/** Deletes a draft from Civitai, or forgets a post that isn't known to be there. */
export const useDeleteCivitaiPost = () =>
  useMutation(() => ({
    mutationFn: (id: number) => api.request("DELETE /api/plugins/civitai/posts/{id}", onPost(id)),
    meta: { inlineError: true },
    onSettled: () => void repost(),
  }));
export const useCivitaiInstall = () =>
  useMutation(() => ({
    mutationFn: (version: number | { id: number; replaces: string }) =>
      api.request("POST /api/plugins/civitai/model-versions/{id}/install", {
        params: { id: String(typeof version === "number" ? version : version.id) },
        query: typeof version === "number" ? {} : { replaces: version.replaces },
      }),
    onSuccess: (download) => {
      queryClient.setQueryData(libraryKeys.files, (listing: LibraryFileListing | undefined) =>
        withDownload(listing, download),
      );
    },
  }));
