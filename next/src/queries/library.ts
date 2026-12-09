import { useMutation, useQuery } from "@tanstack/solid-query";
import type {
  AgentListing,
  LibraryEntry,
  LibraryEntryInput,
  LibraryLoraRating,
} from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { keys } from "./keys";

export type Lora = {
  name: string;
  family: string;
  strength: number;
  triggers: string[];
  kept: number;
  rating: string | null;
};
/** Radiance's model as Library › Models lists it. */
export type RadianceModel = {
  name: string;
  title: string;
  type: string;
  family: string;
  guide: string;
  status: string;
  used: number;
  failing: boolean;
  pinned: boolean;
};

const local = {
  duplicates: (kind: string) => ["library", kind, "duplicates"],
  files: ["library-files"],
  models: ["library-models"],
  proposals: ["library", "proposals"],
  ratings: ["lora-ratings"],
  versions: (kind: string, id: string) => ["library", kind, "versions", id],
};

export const useLibraryItems = (kind: () => string, q: () => string = () => "") =>
  useQuery(() => ({
    queryKey: [...keys.library(kind()), q()],
    queryFn: async () =>
      (
        await api.request("GET /api/plugins/library/items/{kind}", {
          params: { kind: kind() },
          query: q() ? { q: q() } : {},
        })
      ).items ?? [],
  }));
/** LoRAs, optionally only those a model can use. */
export const useLoras = (model: () => string | undefined = () => undefined) =>
  useQuery(() => ({
    queryKey: ["loras", model() ?? ""],
    queryFn: async () =>
      ((
        await api.request("GET /api/plugins/library/loras", {
          query: model() ? { model: model() } : {},
        })
      ).data ?? []) as unknown as Lora[],
  }));
export const useProposals = () =>
  useQuery(() => ({
    queryKey: local.proposals,
    queryFn: async () =>
      (await api.request("GET /api/plugins/library/proposals", { query: { status: "pending" } })) ??
      [],
  }));
export const useVersions = (kind: () => string, id: () => string) =>
  useQuery(() => ({
    queryKey: local.versions(kind(), id()),
    queryFn: async () =>
      (
        await api.request("GET /api/plugins/library/versions/{kind}/{id...}", {
          params: { kind: kind(), id: id() },
          query: {},
        })
      ).versions ?? [],
  }));
/** Files and downloads; polls while anything is downloading, so progress moves. */
export const useFiles = () =>
  useQuery(() => ({
    queryKey: local.files,
    queryFn: () => api.request("GET /api/plugins/library/files"),
    refetchInterval: (q: { state: { data?: AgentListing } }) =>
      q.state.data?.downloads?.some((d) => d.state === "downloading") ? 1000 : false,
  }));
export const useLibraryModels = () =>
  useQuery(() => ({
    queryKey: local.models,
    queryFn: async () =>
      ((await api.request("GET /api/plugins/library/models")).data ?? []).map(
        (row) => row.model as unknown as RadianceModel,
      ),
  }));
export const useLoraRatings = () =>
  useQuery(() => ({
    queryKey: local.ratings,
    queryFn: async () =>
      new Map(
        ((await api.request("GET /api/plugins/library/loras/ratings")).items ?? []).map((r) => [
          r.name,
          r.rating,
        ]),
      ),
  }));
export const useDuplicates = (kind: () => string) =>
  useQuery(() => ({
    queryKey: local.duplicates(kind()),
    queryFn: async () =>
      (await api.request("GET /api/plugins/library/duplicates/{kind}", {
        params: { kind: kind() },
      })) ?? {},
  }));

export const useSaveItem = () =>
  useMutation(() => ({
    mutationFn: (item: LibraryEntryInput) =>
      api.request("PUT /api/plugins/library/items/{kind}/{id...}", {
        params: { kind: item.kind, id: item.id },
        body: item,
      }),
    onSuccess: (item: LibraryEntry) =>
      queryClient.invalidateQueries({ queryKey: keys.library(item.kind) }),
  }));
export const useDeleteItem = () =>
  useMutation(() => ({
    mutationFn: (item: Pick<LibraryEntry, "kind" | "id">) =>
      api.request("DELETE /api/plugins/library/items/{kind}/{id...}", {
        params: { kind: item.kind, id: item.id },
      }),
    onSuccess: (_r, item) => queryClient.invalidateQueries({ queryKey: keys.library(item.kind) }),
  }));
export const useDecideProposal = () =>
  useMutation(() => ({
    mutationFn: (p: { id: string; decision: "approve" | "decline"; version: number }) =>
      api.request("POST /api/plugins/library/proposals/{id}/decision", {
        params: { id: p.id },
        body: p,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["library"] }),
  }));
/** Starts a download, or retries or resumes one with the same name. */
export const useDownload = () =>
  useMutation(() => ({
    mutationFn: (body: { url: string; directory: string; name?: string }) =>
      api.request("POST /api/plugins/library/files", { body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: local.files }),
  }));
/** Stops a running download, keeping its partial file; on a stopped, failed or finished one, discards or clears it. */
export const useStopDownload = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/library/downloads/{id}", { params: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: local.files }),
  }));
export const useDeleteFile = () =>
  useMutation(() => ({
    mutationFn: (f: { directory: string; name: string }) =>
      api.request("DELETE /api/plugins/library/files/{directory}/{name...}", { params: f }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: local.files }),
  }));
export const useRadianceAction = () =>
  useMutation(() => ({
    mutationFn: (p: { name: string; action: "load" | "park" | "unload" | "pin" | "remove" }) =>
      api.request("POST /api/plugins/library/radiance/models/{name}/{action}", { params: p }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: local.models }),
  }));
/** Star, Hide or clear a LoRA's rating, at once, rolling back if Studio refuses. */
export const useRateLora = () =>
  useMutation(() => ({
    mutationFn: (r: LibraryLoraRating) =>
      api.request("PUT /api/plugins/library/loras/ratings", { body: { ratings: [r] } }),
    onMutate: (r) => {
      const previous = queryClient.getQueryData<Map<string, string | null>>(local.ratings);
      queryClient.setQueryData(local.ratings, new Map(previous).set(r.name, r.rating));
      return { previous };
    },
    onError: (_e, _r, context) => queryClient.setQueryData(local.ratings, context?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["loras"] }),
  }));
export const useCheckUpdates = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/civitai/updates/check"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.library("lora") }),
  }));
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
    onSuccess: (_r, p) => queryClient.setQueryData(local.duplicates(p.kind), {}),
  }));
export const usePeopleIdeas = () =>
  useMutation(() => ({
    mutationFn: (p: { assetIds: number[]; avoid: string[] }) =>
      api.request("POST /api/plugins/library/people/ideas", { body: { ...p, request: "" } }),
  }));
/** LoRA Test: one comparison sweeping strengths, plus a run without the LoRA. */
export const useLoraTest = () =>
  useMutation(() => ({
    mutationFn: (p: {
      lora: string;
      model: string;
      prompt: string;
      strengths: number[];
      without: boolean;
    }) =>
      api.request("POST /api/plugins/compare/comparisons", {
        body: {
          prompt: p.prompt,
          title: `${p.lora} strengths`,
          variants: [
            ...(p.without
              ? [{ kind: "image", label: "Without", model: p.model, settings: { loras: [] } }]
              : []),
            ...p.strengths.map((s) => ({
              kind: "image",
              label: s.toFixed(1),
              model: p.model,
              settings: { loras: [{ name: p.lora, strength: s }] },
            })),
          ],
        },
      }),
  }));
