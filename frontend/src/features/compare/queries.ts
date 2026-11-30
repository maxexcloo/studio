import { queryOptions } from "@tanstack/react-query";

import type { CardKind, CharacterView } from "../../../../shared/characters";
import type { ComparisonRating } from "../../../../shared/compare";
import { titleCase } from "../../../../shared/titles";
import { api } from "../../api";
import type { MediaItem } from "../../types";
import { finished } from "../gallery/MediaTile";

export interface ComparisonLocationState {
  comparisonSearch?: string;
  fromComparison?: string;
  fromResult?: { id: string; path: string };
}

export interface Comparison {
  id: string;
  createdAt: string;
  title?: string;
  sourceComparisonId?: string;
  /** The shared seed; empty when the variants used different seeds. */
  seed: string;
  /** The result set every variant belongs to, which the gallery shows together. */
  set?: string;
  /** Present when every variant used the same prompt. */
  prompt?: string;
  /** Present when every variant used the same negative prompt, even an empty one. */
  negative?: string;
  /** The winner's job ID. */
  vote: string | null;
  rating: ComparisonRating | null;
  /** The exact winning image, even when variants share a batch. */
  winnerItemId: string | null;
  variants: { jobId: string; label: string; item: MediaItem | null }[];
  /** What the variants of one result vary ("lighting"); a pick is proposed for its project's brief. */
  axis?: string;
  /** The project whose brief a vote just proposed a change to, in Dream's Inbox. */
  proposal?: { projectId: string; name: string };
  /** The card whose Generate References these are: the winner joins its images. */
  card?: { kind: CardKind; id: string; name: string; view?: CharacterView };
  /** A Dream comparison and its question, with the winning side already set. */
  dream?: { question: string };
}

/** One compare set; it polls only while a variant is still generating. */
export const comparisonQuery = (id: string) =>
  queryOptions({
    queryKey: ["comparison", id],
    queryFn: () => api<Comparison>(`/api/comparisons/${encodeURIComponent(id)}`),
    refetchInterval: (query) =>
      query.state.data?.variants.every((variant) => !variant.item || finished(variant.item))
        ? false
        : 2000,
  });

/** The account's comparisons with their variants, newest first. */
export const comparisonsQuery = queryOptions({
  queryKey: ["comparisons", "list"],
  queryFn: () => api<{ comparisons: Comparison[] }>("/api/comparisons"),
});

/** The saved comparison title, with a heading for records that did not name the comparison. */
export const comparisonTitle = ({
  title,
  axis,
  dream,
}: Pick<Comparison, "title" | "axis" | "dream">) =>
  title || dream?.question || (axis ? `Which ${titleCase(axis)}?` : "Compare");

/** Compare Again recreates finished images, with the winner first. */
export const againItems = ({ variants, winnerItemId }: Comparison) =>
  variants.some(({ item }) => item?.type === "video")
    ? []
    : variants
        .flatMap(({ item }) => (item?.status === "done" ? [item] : []))
        .sort((a, b) => Number(b.id === winnerItemId) - Number(a.id === winnerItemId));

/** Which results each of the account's comparisons holds, to find an item's comparison. */
export const comparisonMembersQuery = queryOptions({
  queryKey: ["comparisons", "members"],
  queryFn: () =>
    api<{ comparisons: { id: string; jobIds: string[]; itemIds?: string[] }[] }>(
      "/api/comparisons?members=1",
    ),
  staleTime: 60_000,
});

/** The newest comparison holding `item` (its chosen image, else its job's), if any. */
export const comparisonOf = (
  members: { comparisons: { id: string; jobIds: string[]; itemIds?: string[] }[] } | undefined,
  item: MediaItem,
) =>
  members?.comparisons.find((comparison) =>
    comparison.jobIds.some((jobId, index) => {
      const chosen = comparison.itemIds?.[index];
      return chosen ? chosen === item.id : Boolean(item.jobId && jobId === item.jobId);
    }),
  )?.id;
