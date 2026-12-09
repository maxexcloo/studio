import { useMutation, useQuery } from "@tanstack/solid-query";
import type {
  AgentDownload,
  AgentListing,
  LibraryEntry,
  LibraryLoraRating,
  StudioResponse,
} from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { onEvent } from "./events";
import { isAdmin, useDeployment, useMe } from "./settings";

/** A LoRA Radiance offers, named by its adapter, with what its Library entry and the account's ratings add. */
export type Lora = {
  name: string;
  family: string;
  strength: number;
  triggers: string[];
  /** Studio keeps no kept rate; always 0. */
  kept: number;
  rating: string | null;
};
export type RadianceModel = NonNullable<
  StudioResponse<"GET /api/plugins/library/models">["data"]
>[number];

const local = {
  all: ["library"],
  duplicates: (kind: string) => ["library", "duplicates", kind],
  files: ["library", "files"],
  items: (kind: string) => ["library", "items", kind],
  loras: (model: string) => ["library", "loras", model],
  models: ["library", "models"],
  proposals: ["library", "proposals"],
  ratings: ["library", "lora-ratings"],
  versions: (kind: string, id: string) => ["library", "versions", kind, id],
};
const refresh = () => void queryClient.invalidateQueries({ queryKey: local.all });

/** The kinds Studio keeps: records of each are saved under these names. */
export type LibraryKind =
  | "guide-bindings"
  | "guides"
  | "loras"
  | "models"
  | "people"
  | "presets"
  | "styles";

/** Every record of a kind, pages joined; records are A–Z by ID as Studio sends them. */
export const useLibraryItems = (kind: () => LibraryKind) =>
  useQuery(() => ({
    queryKey: local.items(kind()),
    queryFn: async () => {
      const items: LibraryEntry[] = [];
      let after: string | undefined;
      do {
        const page = await api.request("GET /api/plugins/library/items/{kind}", {
          params: { kind: kind() },
          query: { after },
        });
        items.push(...(page.items ?? []));
        after = page.nextCursor || undefined;
      } while (after);
      return items;
    },
  }));
/** The LoRAs Radiance offers for a model, or every installed one. */
export const useLoras = (model: () => string | undefined = () => undefined) => {
  const entries = useLibraryItems(() => "loras");
  const ratings = useLoraRatings();
  return useQuery(() => ({
    queryKey: [...local.loras(model() ?? ""), entries.data?.length, ratings.data?.size],
    queryFn: async (): Promise<Lora[]> => {
      // Radiance lists LoRAs per model; without one, the installed catalogue stands in.
      const names = model()
        ? (
            (await api.request("GET /api/plugins/library/loras", { query: { model: model() } }))
              .data ?? []
          ).map((r) => String(r?.id))
        : (entries.data ?? []).filter((e) => e.installed).map((e) => e.id);
      return names.map((name) => {
        const data = (entries.data?.find((e) => e.id === name)?.data ?? {}) as Partial<Lora>;
        return {
          name,
          family: data.family ?? "",
          strength: data.strength ?? 0.8,
          triggers: data.triggers ?? [],
          kept: 0,
          rating: ratings.data?.get(name) ?? null,
        };
      });
    },
  }));
};
export const useProposals = () =>
  useQuery(() => ({
    queryKey: local.proposals,
    queryFn: async () => (await api.request("GET /api/plugins/library/proposals")) ?? [],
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
/** Model and LoRA files beside Radiance, with downloads in flight; their events patch it. Administrators with studio-agent only; it answers empty otherwise. */
export const useFiles = () => {
  const me = useMe();
  const deployment = useDeployment();
  return useQuery(() => ({
    queryKey: local.files,
    queryFn: () =>
      isAdmin(me) && deployment.data?.agent
        ? api.request("GET /api/plugins/library/files")
        : Promise.resolve(null),
  }));
};
export const useLibraryModels = () =>
  useQuery(() => ({
    queryKey: local.models,
    queryFn: async () => (await api.request("GET /api/plugins/library/models")).data ?? [],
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

onEvent("library.adapter.changed", refresh);
onEvent("library.file.removed", refresh);
onEvent("library.fleet.changed", refresh);
onEvent("library.item.deleted", refresh);
onEvent("library.item.saved", refresh);
onEvent("library.lora.rated", refresh);
onEvent("library.proposal.changed", refresh);
onEvent("civitai.updates.checked", refresh);
onEvent("library.download", (download: AgentDownload) => {
  queryClient.setQueryData(local.files, (listing?: AgentListing) =>
    listing
      ? {
          ...listing,
          downloads: [download, ...(listing.downloads ?? []).filter((d) => d.id !== download.id)],
        }
      : listing,
  );
  if (download.state === "done") refresh();
});

/** Saving sends the version it was loaded at, so a change made elsewhere is refused, not lost. */
export const useSaveItem = () =>
  useMutation(() => ({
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
    mutationFn: (p: { name: string; action: "load" | "park" | "unload" | "pin" | "unpin" }) =>
      api.request("POST /api/plugins/library/radiance/models/{name}/{action}", { params: p }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: local.models }),
  }));
/** Like, Dislike or clear a LoRA's rating, at once, rolling back if Studio refuses. */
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
  }));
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
