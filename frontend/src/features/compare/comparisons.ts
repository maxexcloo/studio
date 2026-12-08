// A comparison's sides and what can be done to it, over the Compare plugin. Compare's events (and
// its variants' job and media events) keep every comparison query current.
import {
  type InfiniteData,
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "studio-web";
import { type Comparison, type ComparisonPage, compareKeys } from "studio-web/compare";
import type { CompareVariant, CompareVariantInputInput } from "studio-web/types";

import { plural } from "../../ui/plural";
import type { Kind } from "../generation/composer/models";

export type { Comparison };
export type ComparisonRating = "dislike" | "like" | "neutral";

/** One side: a result of a variant, or the variant alone while it has none. */
export interface Side {
  key: string;
  variant: CompareVariant;
  mediaId?: number;
  /** The side's name: its variant's label, numbered where a variant made several. */
  label: string;
}

/**
 * Each variant's name: its label, else its model's; variants that would share one (images compared
 * as they are, from one model) add their letter.
 */
function variantNames(variants: CompareVariant[], modelName: (id: string) => string) {
  const names = variants.map((variant) => variant.label || modelName(variant.model) || "Variant");
  return names.map((name, index) =>
    names.indexOf(name) === names.lastIndexOf(name)
      ? name
      : `${name} ${String.fromCharCode(65 + index)}`,
  );
}

/** Each variant's results in order, or the variant alone while it has none. */
export function sidesOf(comparison: Comparison, modelName: (id: string) => string): Side[] {
  const variants = comparison.variants ?? [];
  const names = variantNames(variants, modelName);
  return variants.flatMap((variant, position) => {
    const name = names[position]!;
    const media = variant.mediaIds ?? [];
    if (!media.length) return [{ key: `v${variant.position}`, variant, label: name }];
    return media.map((mediaId, index) => ({
      key: `m${mediaId}`,
      variant,
      mediaId,
      label: media.length > 1 ? `${name} · ${index + 1}` : name,
    }));
  });
}

/** "3 Variants · Winner Picked" */
export const summaryOf = (comparison: Comparison) => {
  const variants = plural(comparison.variants?.length ?? 0, "Variant");
  return comparison.winnerId ? `${variants} · Winner Picked` : variants;
};

export const titleOf = (comparison: Comparison) =>
  comparison.title || comparison.prompt || "Comparison";

export const archived = (comparison: Comparison) => comparison.archivedAt !== undefined;

/** What a job kind makes: images or videos, cloud or local. */
export const outputOf = (kind = "image"): Kind =>
  kind.replace("cloud.", "") === "video" ? "video" : "image";

/** What a comparison's variants make. */
export const kindOf = (comparison: Comparison) => outputOf(comparison.variants?.[0]?.kind);

const params = (id: number) => ({ id: String(id) });

/**
 * Shows a rating or winner at once wherever the comparison is cached; Compare's event then
 * refetches it, and a failure puts back the fields it replaced.
 */
function patch(client: QueryClient, id: number, change: Partial<Comparison>) {
  let previous: Partial<Comparison> = {};
  const apply = (comparison: Comparison) => {
    if (comparison.id !== id) return comparison;
    previous = Object.fromEntries(
      Object.keys(change).map((field) => [field, comparison[field as keyof Comparison]]),
    );
    return { ...comparison, ...change };
  };
  client.setQueriesData<Comparison | InfiniteData<ComparisonPage>>(
    { queryKey: compareKeys.all },
    (data) =>
      !data
        ? data
        : "pages" in data
          ? {
              ...data,
              pages: data.pages.map((page) => ({
                ...page,
                comparisons: page.comparisons?.map(apply) ?? null,
              })),
            }
          : "variants" in data
            ? apply(data)
            : data,
  );
  return previous;
}

/**
 * Rating, renaming, archiving, Again, the winner, new variants and retrying a failed one; their
 * events refresh the views.
 */
export function useCompareActions() {
  const client = useQueryClient();
  const restore = (_error: unknown, { id }: { id: number }, previous?: Partial<Comparison>) =>
    previous && patch(client, id, previous);
  const edit = useMutation({
    mutationFn: ({ id, rating }: { id: number; rating: ComparisonRating }) =>
      api.request("PATCH /api/plugins/compare/comparisons/{id}", {
        body: { rating },
        params: params(id),
      }),
    onMutate: ({ id, rating }) => patch(client, id, { rating }),
    onError: restore,
  });
  const rename = useMutation({
    meta: { inlineError: true },
    mutationFn: ({ id, title }: { id: number; title: string }) =>
      api.request("PATCH /api/plugins/compare/comparisons/{id}", {
        body: { title },
        params: params(id),
      }),
  });
  const archive = useMutation({
    mutationFn: ({ id, restore }: { id: number; restore: boolean }) =>
      restore
        ? api.request("POST /api/plugins/compare/comparisons/{id}/restore", { params: params(id) })
        : api.request("DELETE /api/plugins/compare/comparisons/{id}", { params: params(id) }),
  });
  const again = useMutation({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/compare/comparisons/{id}/again", { params: params(id) }),
  });
  const winner = useMutation({
    mutationFn: ({ id, mediaId }: { id: number; mediaId: number | null }) =>
      api.request("PUT /api/plugins/compare/comparisons/{id}/winner", {
        body: { mediaId },
        params: params(id),
      }),
    onMutate: ({ id, mediaId }) => patch(client, id, { winnerId: mediaId ?? undefined }),
    onError: restore,
  });
  const variants = useMutation({
    mutationFn: ({ id, variants }: { id: number; variants: CompareVariantInputInput[] }) =>
      api.request("POST /api/plugins/compare/comparisons/{id}/variants", {
        body: { variants },
        params: params(id),
      }),
  });
  const retry = useMutation({
    mutationFn: ({ id, position }: { id: number; position: number }) =>
      api.request("POST /api/plugins/compare/comparisons/{id}/variants/{position}/retry", {
        params: { ...params(id), position: String(position) },
      }),
  });
  /** Rating it as it already is clears the rating. */
  const rate = (comparison: Comparison, rating: Exclude<ComparisonRating, "neutral">) =>
    edit.mutate({ id: comparison.id, rating: comparison.rating === rating ? "neutral" : rating });
  return { again, archive, edit, rate, rename, retry, variants, winner };
}

/** The comparison's prompt and variants as a run input, for the composer and new variants. */
export const comparisonTemplate = (id: number) =>
  api.request("GET /api/plugins/compare/comparisons/{id}/recreate", { params: params(id) });
