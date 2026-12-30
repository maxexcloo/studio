import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import { createEffect, createMemo } from "solid-js";

import { api } from "../api/client";
import type {
  AgentMoveInput,
  JSONValue,
  LibraryDownloadFormInput,
  LibraryEntry,
  StoreRecipeInput,
} from "../api/types.gen";
import { settingsQueries } from "../data/cache/settings";
import { libraryQueries } from "../data/library/library";
import { libraryKeys } from "../data/library/library-keys";
import { likeRateMinimum, loraStrength } from "../data/models/models";
import { queryClient, ready, shared } from "./client";
import { dreamQueries } from "./dream";
import { gated } from "./gate";
import { hasPlugin, isAdmin, meQuery, useDeployment, useMe } from "./settings";
import { useLoraRatings } from "./taste";

/** How often recent likes and discards liked each model's and LoRA's results in Dream. */
export const useLikeRates = (enabled: () => boolean) =>
  useQuery(() => ({ ...dreamQueries.likeRates(), enabled: enabled() }));

/** A LoRA Radiance offers, named by its adapter, with what its Library entry and the account's ratings add. */
export type Lora = {
  name: string;
  family: string;
  strength: number;
  triggers: string[];
  /** A slider's word for each side; only the side its strength pulls to is added. */
  slider?: { positive: string; negative: string };
  /** The share of Dream's recent liked and discarded results made with it that were liked. */
  liked: number | null;
  description: string;
  source?: string;
  /** The strengths its record suggests, lowest and highest. */
  range?: [number, number];
  /** Runs the account has made with it, and the newest item they made, which pictures it. */
  uses: number;
  latest?: number;
  rating: string | null;
  /** Its rank, as Radiance lists it for a model. */
  rank?: number;
  /** Its record's role; an edit LoRA suits only edits and outpainting, and a speed one comes with its model. */
  role?: string;
  /** Kept out of pickers by its record. */
  hidden: boolean;
  /** No administrator has reviewed it, so pickers list it last. */
  unreviewed: boolean;
};
/** What a LoRA's record keeps in its data. */
type LoraRecord = Partial<
  Pick<Lora, "family" | "hidden" | "role" | "slider" | "source" | "strength">
> & {
  base?: string;
  strengthRange?: number[];
  triggers?: string[];
};

/** A LoRA's words for the prompt: a slider's two, else its trigger words. */
export const wordsOf = (d: Pick<LoraRecord, "slider" | "triggers">) =>
  d.slider ? [d.slider.positive, d.slider.negative].filter(Boolean) : (d.triggers ?? []);

/** Reads the Library again, after a change to any of its records. */
export const refresh = () => void queryClient.invalidateQueries({ queryKey: libraryKeys.all });

/** The kinds Studio keeps: records of each are saved under these names. */
export type LibraryKind = "guides" | "loras" | "models" | "styles";

/** Every record of a kind, pages joined; records are A–Z by ID as Studio sends them. */
export const useLibraryItems = (kind: () => LibraryKind) => {
  const list = useInfiniteQuery(
    () => ({
      ...libraryQueries.items(kind()),
      select: (data) => data.pages.flatMap((page) => page.items ?? []),
    }),
    () => queryClient,
  );
  // Readers that mount together share the list; one's call mustn't restart another's read.
  createEffect(
    () => list.hasNextPage && !list.isFetchingNextPage,
    (more) => void (more && list.fetchNextPage({ cancelRefetch: false })),
  );
  return list;
};
/** A LoRA's title by its ID, or nothing for one the Library doesn't hold or while it loads. */
export const useLoraTitles = shared(() => {
  const entries = useLibraryItems(() => "loras");
  const titles = createMemo(
    () => new Map((ready(entries) ?? []).map((e) => [e.id, e.name || e.id])),
  );
  return (name: string) => titles().get(name);
});
/** A LoRA's title by its ID, the ID itself while the Library names none or is still loading. */
export const useLoraTitle = () => {
  const titles = useLoraTitles();
  return (name: string) => titles(name) ?? name;
};
/** The strength a LoRA runs at when none is given. */
export const useLoraStrength = shared(() => {
  const entries = useLibraryItems(() => "loras");
  const strengths = createMemo(
    () =>
      new Map((ready(entries) ?? []).map((e) => [e.id, loraStrength(e.data as LoraRecord | null)])),
  );
  return (name: string) => strengths().get(name) ?? loraStrength();
});
/** The account's saved recipes by name, and the combinations it often likes. */
export const useRecipes = () => useQuery(() => libraryQueries.recipes());
/** Saves a recipe, over the one of its name; the change reaches every list as an event. */
export const useSaveRecipe = () =>
  useMutation(() => ({
    mutationFn: (body: StoreRecipeInput) => api.request("PUT /api/library/recipes", { body }),
  }));
export const useDeleteRecipe = () =>
  useMutation(() => ({
    mutationFn: (name: string) => api.request("DELETE /api/library/recipes", { query: { name } }),
  }));
/** The LoRAs Radiance offers for a model, or every installed one. */
export const useLoras = (
  model: () => string | undefined = () => undefined,
  enabled: () => boolean = () => true,
) => {
  const entries = useLibraryItems(() => "loras");
  const ratings = useLoraRatings();
  const me = useMe();
  const usage = useQuery(() => ({
    ...gated(libraryQueries.loraUsage(), enabled(), { items: [] }),
    select: (r) => new Map((r.items ?? []).map((i) => [i.name, i])),
  }));
  const rates = useLikeRates(() => enabled() && hasPlugin(me, "dream"));
  const likedOf = (r?: { liked: number; decided: number }) =>
    r && r.decided >= likeRateMinimum ? Math.round((100 * r.liked) / r.decided) : null;
  return useQuery(() => {
    const on = enabled();
    const chosen = on ? model() : undefined;
    // Read once they arrive: reading one still loading in `select` would hold every other change.
    const records = on ? (ready(entries) ?? []) : [],
      uses = on ? ready(usage) : undefined,
      rated = on ? ready(ratings) : undefined;
    return {
      // Radiance lists LoRAs per model; without one, the installed catalogue stands in.
      ...gated(libraryQueries.loras(chosen ?? ""), !!chosen, { data: [] }),
      select: (listing: { data?: unknown[] | null }): Lora[] => {
        const ranks = new Map(
          (listing.data ?? []).map((r) => {
            const row = (r ?? {}) as { id?: unknown; rank?: unknown };
            return [String(row.id), typeof row.rank === "number" ? row.rank : undefined];
          }),
        );
        const byName = new Map(records.map((e) => [e.id, e]));
        const liked = new Map((ready(rates)?.loras ?? []).map((l) => [l.name, l]));
        return (
          chosen ? [...ranks.keys()] : records.filter((e) => e.installed).map((e) => e.id)
        ).map((name) => {
          const record = byName.get(name),
            data = (record?.data ?? {}) as LoraRecord;
          const [min, max] = data.strengthRange ?? [];
          return {
            name,
            family: data.family || data.base || "",
            strength: loraStrength(data),
            triggers: wordsOf(data),
            slider: data.slider,
            liked: likedOf(liked.get(name)),
            description: record?.description ?? "",
            source: data.source,
            range: min !== undefined && max !== undefined && min < max ? [min, max] : undefined,
            uses: uses?.get(name)?.uses ?? 0,
            latest: uses?.get(name)?.latest,
            rating: rated?.get(name) ?? null,
            rank: ranks.get(name),
            role: data.role,
            hidden: data.hidden === true,
            unreviewed: !!record && !record.reviewed,
          };
        });
      },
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
/** Model and LoRA files beside Radiance, with downloads in flight; their events patch it. Administrators with studio-agent only; it answers empty otherwise. */
export const useFiles = () => {
  const me = useMe();
  const deployment = useDeployment();
  return useQuery(() =>
    gated(libraryQueries.files(), isAdmin(me) && !!ready(deployment)?.agent, null),
  );
};
/** Only the downloads in flight, which Activity shows, without the files listing's matching. Administrators with studio-agent only. */
export const useDownloads = () => {
  const me = useMe();
  const deployment = useDeployment();
  return useQuery(() =>
    gated(libraryQueries.downloads(), isAdmin(me) && !!ready(deployment)?.agent, null),
  );
};
/** What Models, the section Library opens on, reads first, fetched ahead of a first visit. */
export function preloadModels() {
  void queryClient.prefetchQuery(libraryQueries.models());
  for (const kind of ["models", "guides"])
    void queryClient.prefetchInfiniteQuery(libraryQueries.items(kind));
  void queryClient.prefetchQuery(
    settingsQueries.usage(queryClient.getQueryData(meQuery.queryKey)?.id, 30),
  );
}

/**
 * What an administrator saves by hand keeps a reviewed record so; one waiting, never reviewed or
 * changed since, stays waiting until it is read in the Library. An import or Undo Delete does the same.
 */
export const keptReviewed = (item: Pick<LibraryEntry, "reviewed">) =>
  !!item.reviewed && !item.reviewed.changed;

/** Saves a record at the version it was loaded at, so a change made elsewhere is refused, not lost. */
export const saveItem = (item: LibraryEntry) =>
  api.request("PUT /api/library/items/{kind}/{id...}", {
    params: { kind: item.kind, id: item.id },
    body: { ...item, review: item.review ?? keptReviewed(item) },
  });
/** Saves a LoRA's default strength on its record as it stands now, leaving the rest of it. */
export const useSaveStrength = () =>
  useMutation(() => ({
    mutationFn: async ({ name, strength }: { name: string; strength: number }) => {
      const item = await api.request("GET /api/library/items/{kind}/{id...}", {
        params: { kind: "loras", id: name },
      });
      return saveItem({ ...item, data: { ...(item.data as object), strength } as JSONValue });
    },
    onSuccess: refresh,
  }));
/** Starts a download, or retries or resumes one with the same name. */
export const useDownload = () =>
  useMutation(() => ({
    mutationFn: (body: LibraryDownloadFormInput) =>
      api.request("POST /api/library/files", { body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));
/** Stops a running download, keeping its partial file; on a stopped, failed or finished one, discards or clears it. */
export const useStopDownload = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/library/downloads/{id}", { params: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));
/** Moves a model file to another disk, its fleet entry with it; Activity follows it. */
export const useMoveFile = () =>
  useMutation(() => ({
    mutationFn: (body: AgentMoveInput) => api.request("POST /api/library/moves", { body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));

/**
 * Library templates of one kind: the assistant's Improve Prompt, Animate (with modifiers) or change
 * templates. One no administrator has reviewed is left out unless `keep` names it, as already chosen.
 */
export const useTemplates = (
  kind: "animate" | "change" | "improve",
  keep: () => string[] = () => [],
) =>
  useQuery(() => {
    const kept = keep();
    return {
      ...libraryQueries.templates(kind),
      select: (r) => (r.items ?? []).filter((t) => !t.unreviewed || kept.includes(t.id)),
    };
  });
