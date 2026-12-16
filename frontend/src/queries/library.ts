import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import { createEffect } from "solid-js";

import { api, StudioError, unreachable } from "../api/client";
import type { AgentFile, LibraryEntry, LibraryLoraRating, StudioResponse } from "../api/types.gen";
import { settingsQueries } from "../data/core";
import { keepRateMinimum } from "../data/plugins/dream/queries";
import { libraryKeys, libraryQueries } from "../data/plugins/library/queries";
import { optimistic, queryClient } from "./client";
import { useKeepRates } from "./dream";
import { gated } from "./gate";
import { hasPlugin, isAdmin, meQuery, useDeployment, useMe } from "./settings";

/** A LoRA Radiance offers, named by its adapter, with what its Library entry and the account's ratings add. */
export type Lora = {
  name: string;
  family: string;
  strength: number;
  triggers: string[];
  /** The share of recent Dream verdicts that kept results made with it, once enough back it. */
  kept: number | null;
  source?: string;
  /** Runs the account has made with it. */
  uses: number;
  rating: string | null;
};
type Ratings = StudioResponse<"GET /api/plugins/library/loras/ratings">;

const refresh = () => void queryClient.invalidateQueries({ queryKey: libraryKeys.all });

/** The kinds Studio keeps: records of each are saved under these names. */
export type LibraryKind =
  | "guide-bindings"
  | "guides"
  | "loras"
  | "models"
  | "packs"
  | "people"
  | "phrases"
  | "presets"
  | "styles";

/** Every record of a kind, pages joined; records are A–Z by ID as Studio sends them. */
export const useLibraryItems = (kind: () => LibraryKind) => {
  const list = useInfiniteQuery(() => ({
    ...libraryQueries.items(kind()),
    select: (data) => data.pages.flatMap((page) => page.items ?? []),
  }));
  createEffect(
    () => list.hasNextPage && !list.isFetchingNextPage,
    (more) => void (more && list.fetchNextPage()),
  );
  return list;
};
/** The LoRAs Radiance offers for a model, or every installed one. */
export const useLoras = (model: () => string | undefined = () => undefined) => {
  const entries = useLibraryItems(() => "loras");
  const ratings = useLoraRatings();
  const me = useMe();
  const usage = useQuery(() => ({
    ...libraryQueries.loraUsage(),
    select: (r) => new Map((r.items ?? []).map((i) => [i.name, i.uses])),
  }));
  const rates = useKeepRates(() => hasPlugin(me, "dream"));
  const keptOf = (name: string) => {
    const r = rates.data?.loras?.find((l) => l.name === name);
    return r && r.decided >= keepRateMinimum ? Math.round((100 * r.kept) / r.decided) : null;
  };
  return useQuery(() => {
    const chosen = model();
    return {
      // Radiance lists LoRAs per model; without one, the installed catalogue stands in.
      ...gated(libraryQueries.loras(chosen ?? ""), !!chosen, { data: [] }),
      select: (listing: { data?: unknown[] | null }): Lora[] =>
        (chosen
          ? (listing.data ?? []).map((r) => String((r as { id?: unknown } | null)?.id))
          : (entries.data ?? []).filter((e) => e.installed).map((e) => e.id)
        ).map((name) => {
          const data = (entries.data?.find((e) => e.id === name)?.data ?? {}) as Partial<Lora>;
          return {
            name,
            family: data.family ?? "",
            strength: data.strength ?? 0.8,
            triggers: data.triggers ?? [],
            kept: keptOf(name),
            source: data.source,
            uses: usage.data?.get(name) ?? 0,
            rating: ratings.data?.get(name) ?? null,
          };
        }),
    };
  });
};
/** The names of the LoRAs Radiance offers for a model, gated until one is wanted. */
export const useLoraNames = (model: () => string | undefined) =>
  useQuery(() => ({
    ...gated(libraryQueries.loras(model() ?? ""), !!model(), { data: [] }),
    select: (listing: { data?: unknown[] | null }) =>
      (listing.data ?? []).map((r) => String((r as { id?: unknown } | null)?.id)),
  }));
export const useProposals = () =>
  useQuery(() => ({ ...libraryQueries.proposals(), select: (r) => r ?? [] }));
export const useVersions = (kind: () => string, id: () => string) =>
  useQuery(() => ({
    ...libraryQueries.versions(kind(), id()),
    select: (r) => r.versions ?? [],
  }));
/** Model and LoRA files beside Radiance, with downloads in flight; their events patch it. Administrators with studio-agent only; it answers empty otherwise. */
export const useFiles = () => {
  const me = useMe();
  const deployment = useDeployment();
  return useQuery(() =>
    gated(libraryQueries.files(), isAdmin(me) && !!deployment.data?.agent, null),
  );
};
/** What Models, the section Library opens on, reads first, fetched ahead of a first visit. */
export function preloadModels() {
  void queryClient.prefetchQuery(libraryQueries.models());
  for (const kind of ["models", "guide-bindings", "guides"])
    void queryClient.prefetchInfiniteQuery(libraryQueries.items(kind));
  void queryClient.prefetchQuery(
    settingsQueries.usage(queryClient.getQueryData(meQuery.queryKey)?.id, 30),
  );
}
export const useLibraryModels = () =>
  useQuery(() => ({ ...libraryQueries.models(), select: (r) => r.data ?? [] }));
export const useLoraRatings = () =>
  useQuery(() => ({
    ...libraryQueries.loraRatings(),
    select: (r) => new Map((r.items ?? []).map((each) => [each.name, each.rating])),
  }));
export const useDuplicates = (kind: () => string) =>
  useQuery(() => ({ ...libraryQueries.duplicates(kind()), select: (r) => r ?? {} }));

/** Saving sends the version it was loaded at, so a change made elsewhere is refused, not lost; a form passes `inline` to show its own error. */
export const useSaveItem = (inline = false) =>
  useMutation(() => ({
    meta: { inlineError: inline },
    mutationFn: (item: LibraryEntry) =>
      api.request("PUT /api/plugins/library/items/{kind}/{id...}", {
        params: { kind: item.kind, id: item.id },
        body: item,
      }),
    onSuccess: refresh,
  }));
export const useDeleteItem = () =>
  useMutation(() => ({
    mutationFn: (item: Pick<LibraryEntry, "kind" | "id" | "version">) =>
      api.request("DELETE /api/plugins/library/items/{kind}/{id...}", {
        params: { kind: item.kind, id: item.id },
        query: { version: String(item.version) },
      }),
    onSuccess: refresh,
  }));
/** Accepting saves the draft's record; declining keeps the record as it is. */
export const useDecideProposal = () =>
  useMutation(() => ({
    mutationFn: (p: { id: string; decision: "accept" | "decline"; version: number }) =>
      api.request("POST /api/plugins/library/proposals/{id}/decision", {
        params: { id: p.id },
        body: { decision: p.decision, version: p.version },
      }),
    onSuccess: refresh,
  }));
/** Starts a download, or retries or resumes one with the same name. */
export const useDownload = () =>
  useMutation(() => ({
    mutationFn: (body: { url: string; directory: string; name?: string }) =>
      api.request("POST /api/plugins/library/files", { body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));
const uploadRoute = "PUT /api/plugins/library/files/{directory}/{name...}";
/** Sends a file from this device into a folder beside Radiance, reporting the percentage sent; the dialog shows its error. */
export const useUploadFile = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: (u: {
      directory: string;
      name: string;
      file: File;
      signal: AbortSignal;
      onProgress: (pct: number) => void;
    }) =>
      // XMLHttpRequest, unlike fetch, reports upload progress.
      new Promise<AgentFile>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open(
          "PUT",
          api.url(uploadRoute, {
            params: { directory: u.directory, name: u.name },
          }),
        );
        xhr.responseType = "json";
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) u.onProgress(Math.round((e.loaded / e.total) * 100));
        };
        xhr.onload = () =>
          xhr.status < 300
            ? resolve(xhr.response as AgentFile)
            : reject(
                new StudioError(
                  uploadRoute,
                  xhr.status,
                  (xhr.response as { error?: string } | null)?.error ??
                    `Upload failed (${xhr.status}).`,
                ),
              );
        xhr.onerror = () => reject(new StudioError(uploadRoute, 0, unreachable));
        xhr.onabort = () => reject(new StudioError(uploadRoute, 0, "Upload cancelled."));
        u.signal.addEventListener("abort", () => xhr.abort(), { once: true });
        xhr.send(u.file);
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));
/** Stops a running download, keeping its partial file; on a stopped, failed or finished one, discards or clears it. */
export const useStopDownload = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/library/downloads/{id}", { params: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));
export const useDeleteFile = () =>
  useMutation(() => ({
    mutationFn: (f: { directory: string; name: string }) =>
      api.request("DELETE /api/plugins/library/files/{directory}/{name...}", { params: f }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));
export const useRadianceAction = () =>
  useMutation(() => ({
    mutationFn: (p: { name: string; action: "load" | "park" | "unload" | "pin" | "unpin" }) =>
      api.request("POST /api/plugins/library/radiance/models/{name}/{action}", { params: p }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.models }),
  }));
/** Like, Dislike or clear a LoRA's rating, at once, rolling back if Studio refuses. */
export const useRateLora = () => {
  const rate = useMutation(() => ({
    mutationFn: (r: LibraryLoraRating) =>
      api.request("PUT /api/plugins/library/loras/ratings", { body: { ratings: [r] } }),
  }));
  return {
    mutate: optimistic(rate, (r) => {
      const previous = queryClient.getQueryData<Ratings>(libraryKeys.loraRatings);
      queryClient.setQueryData<Ratings>(libraryKeys.loraRatings, {
        items: [...(previous?.items ?? []).filter((each) => each.name !== r.name), r],
      });
      return () => queryClient.setQueryData(libraryKeys.loraRatings, previous);
    }),
  };
};
export const useCheckUpdates = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/civitai/updates/check"),
  }));
/** Folds `sources` into `target`, whose own settings win, and deletes the sources. */
export const useMerge = () =>
  useMutation(() => ({
    mutationFn: (p: {
      kind: string;
      target: { id: string; version: number };
      sources: { id: string; version: number }[];
    }) =>
      api.request("POST /api/plugins/library/merge/{kind}", {
        params: { kind: p.kind },
        body: { target: p.target, sources: p.sources },
      }),
    onSuccess: refresh,
  }));
export const usePeopleIdeas = () =>
  useMutation(() => ({
    mutationFn: (p: { assetIds: number[]; avoid: string[] }) =>
      api.request("POST /api/plugins/library/people/ideas", { body: { ...p, request: "" } }),
  }));
/** The assistant's reading of a person's cover image. */
export const usePeopleDescribe = () =>
  useMutation(() => ({
    mutationFn: (mediaId: number) =>
      api.request("POST /api/plugins/library/people/describe", { body: { mediaId } }),
  }));
/** Whether Radiance offers a LoRA for a model, and whether Studio manages its loading. */
export const useLoraInfo = (id: () => string, model: () => string) =>
  useQuery(() => libraryQueries.loraInfo(id(), model()));
/** Loads a Studio-managed LoRA into Radiance, or unloads it. */
export const useLoraActivation = () =>
  useMutation(() => ({
    mutationFn: (p: { id: string; load: boolean }) =>
      p.load
        ? api.request("POST /api/plugins/library/loras/activation", { body: { id: p.id } })
        : api.request("DELETE /api/plugins/library/loras/activation", { body: { id: p.id } }),
    onSuccess: refresh,
  }));
