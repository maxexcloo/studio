import { type InfiniteData, useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../api/client";
import type { CivitaiMediaPage, StudioRequest, StudioResponse } from "../api/types.gen";
import { type LibraryFileListing, libraryKeys, withDownload } from "../data/cache/library";
import {
  civitaiKeys,
  civitaiQueries,
  type CivitaiBookmarkEditInput,
  type CivitaiItem,
  type CivitaiMediaQuery,
  type CivitaiModelQuery,
} from "../data/plugins/civitai/queries";
import { queryClient, useRollback } from "./client";
import { onEvent } from "./events";
import { useObserved, useObservedPages } from "./observed";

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
/** The creators the account follows on Civitai, kept by Studio. */
export const useCivitaiFollows = () =>
  useObserved(() => ({ ...civitaiQueries.follows(), select: (r) => r.items ?? [] }));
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
/** Changes an item in every listing on hand, so none asks Civitai again for it. */
function patchItems(mark: (i: CivitaiItem) => CivitaiItem) {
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
