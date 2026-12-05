// Dream's views beyond the deck: Review (recent cards and their verdicts), Discards (passed
// results, hidden until deleted), History (every decision kept, legacy's included), This Week and
// a project's results. Each lists results, one per member, newest first.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type DreamCard, dreamKeys, type DreamKind } from "studio-web";
import { dreamViews } from "studio-web/dream";
import type { JSONValue } from "studio-web/types";

import { mediaOf, titleOf } from "./dream";

/** One result in a view: its media, a verdict badge and the card it came from. */
export type Result = {
  at: number;
  card?: DreamCard;
  choice?: string;
  key: string;
  kind: DreamKind;
  media: number;
  /** Dream's own score for the result against its project's brief, out of 10. */
  review?: number;
  title: string;
};

export const CHOICE_LABELS: Record<string, string> = {
  keep: "Accepted",
  like: "Liked",
  pass: "Passed",
};

/** A card's results; `only` keeps the members with that choice, such as Discards' passes. */
export function resultsOf(cards: DreamCard[], only?: string): Result[] {
  return cards.flatMap((card) => {
    const members = new Map((card.choices ?? []).map((each) => [each.mediaId, each]));
    return mediaOf(card)
      .filter((media) => only === undefined || members.get(media)?.choice === only)
      .map((media) => ({
        at: card.createdAt,
        card,
        choice: members.get(media)?.choice || (card.status === "failed" ? "failed" : undefined),
        key: `${card.id}:${media}`,
        kind: card.kind === "video" ? "video" : "image",
        media,
        review: members.get(media)?.reviewScore ?? card.reviewScore,
        title: titleOf(card),
      }));
  });
}

type Fields = Record<string, JSONValue>;
const fieldsOf = (value: JSONValue): Fields =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
const numberOf = (value: JSONValue | undefined) => (typeof value === "number" ? value : 0);

/** A History record: Studio's own decisions name their members; legacy's name one result. */
function historyResults(source: string, value: JSONValue): Result[] {
  const record = fieldsOf(value);
  const kind = record.kind === "video" ? "video" : "image";
  if (source.startsWith("legacy:")) {
    const data = fieldsOf(record.data ?? null);
    const media = numberOf(record.mediaId);
    const choice = typeof data.verdict === "string" ? data.verdict : undefined;
    const at = numberOf(data.decidedAt ?? data.at ?? data.time);
    const title = typeof data.prompt === "string" ? data.prompt : "Dream";
    return media ? [{ at, choice, key: source, kind, media, title }] : [];
  }
  const members = Array.isArray(record.members) ? record.members.map(fieldsOf) : [];
  const prompt = typeof record.prompt === "string" ? record.prompt : "";
  return members.map((member) => ({
    at: numberOf(record.decidedAt),
    choice: typeof member.choice === "string" ? member.choice : undefined,
    key: `${source}:${numberOf(member.mediaId)}`,
    kind,
    media: numberOf(member.mediaId),
    title: prompt.split(/[.,\n]/, 1)[0]?.trim() || "Dream",
  }));
}

export function useCardView(view: "discarded" | "review", kind: DreamKind) {
  const list = useInfiniteQuery(dreamViews.view(view, kind));
  const cards = list.data?.pages.flatMap((page) => page.cards ?? []) ?? [];
  return { list, results: resultsOf(cards, view === "discarded" ? "pass" : undefined) };
}

export function useProjectResults(id: number) {
  const list = useInfiniteQuery(dreamViews.results(id));
  const cards = list.data?.pages.flatMap((page) => page.cards ?? []) ?? [];
  return { list, results: resultsOf(cards) };
}

export function useHistory(kind: DreamKind) {
  const list = useInfiniteQuery(dreamViews.history(kind));
  const results =
    list.data?.pages.flatMap((page) =>
      (page.history ?? []).flatMap((entry) => historyResults(entry.source, entry.record)),
    ) ?? [];
  return { list, results };
}

export const useWeek = () => useQuery(dreamViews.week());

export function useViewActions() {
  const client = useQueryClient();
  const settle = () => client.invalidateQueries({ queryKey: dreamKeys.all });
  /** Keeps a passed result after all, taking back the dislike its pass set. */
  const accept = useMutation({
    mutationFn: (media: number) =>
      api.request("POST /api/plugins/dream/discarded/{id}/accept", {
        params: { id: String(media) },
      }),
    onSettled: settle,
  });
  /** Deletes every passed result and its files for good. */
  const deleteAll = useMutation({
    mutationFn: () => api.request("DELETE /api/plugins/dream/discarded"),
    onSettled: settle,
  });
  /** Withdraws a decided card's verdict, which returns it to the deck. */
  const undo = useMutation({
    mutationFn: (card: DreamCard) =>
      api.request("DELETE /api/plugins/dream/cards/{id}/verdict", {
        params: { id: String(card.id) },
      }),
    onSettled: settle,
  });
  return { accept, deleteAll, undo };
}
