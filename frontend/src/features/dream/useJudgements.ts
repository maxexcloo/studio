import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";

import { failure, post } from "../../api";
import { galleryKey, galleryReviewKey } from "../gallery/queries";
import { mediaDraft } from "../gallery/useMediaAction";
import { useGenerationActions } from "../generation/GenerationProvider";
import { useOpenComposer } from "../generation/openComposer";
import { queueQuery } from "../generation/Queue";
import type { Verdict } from "./choices";
import { type DeckCard, cardIds } from "./deck";
import {
  dreamItemPath,
  dreamQuery,
  libraryReviewPath,
  pairAnswerPath,
  setAnswerPath,
} from "./queries";
import type { Judgement } from "./verdicts";

const judgementScope = { id: "dream-judgements" };

/**
 * Sends a verdict: Dream results move to the gallery or, disliked, out of sight; gallery images
 * teach, and a Like or Dislike rates them too. A card whose item has gone since it was drawn
 * just leaves the deck; other failures put it back.
 */
export function useJudge(
  onFailed: (card: DeckCard, judgement: Judgement) => void,
  onLibraryJudged?: () => void,
) {
  const client = useQueryClient();
  const openComposer = useOpenComposer();
  const { setDraft } = useGenerationActions();
  return useMutation({
    mutationFn: async (judgement: Judgement) => {
      if (judgement.passReason)
        return post("/api/dream/pass", {
          ids: cardIds(judgement.card),
          reason: judgement.passReason,
        });
      if (judgement.card.kind === "pair") {
        return post(pairAnswerPath(judgement.card.pairId), {
          answer: judgement.verdict,
          ...(judgement.superLike && { like: true }),
          ...("likedSides" in judgement && judgement.likedSides && { liked: judgement.likedSides }),
        });
      }
      if (judgement.card.kind === "set")
        return post(setAnswerPath(judgement.card.setId), {
          ids: cardIds(judgement.card),
          verdict: judgement.verdict,
          ...("likedId" in judgement && judgement.likedId && { likedId: judgement.likedId }),
          ...("overrides" in judgement &&
            judgement.overrides && { overrides: judgement.overrides }),
        });
      const { item } = judgement.card;
      const verdict = judgement.verdict as Verdict;
      if (judgement.card.kind === "library")
        return post(libraryReviewPath(item), {
          reviewed: true,
          ...(verdict !== "keep" && { rating: verdict === "like" ? "liked" : "disliked" }),
        });
      if (verdict === "discard") return post(dreamItemPath(item, "discard"));
      if (verdict === "more") return post(dreamItemPath(item, "more"));
      if (verdict === "variations") {
        await post(dreamItemPath(item, "variations"));
        return client.invalidateQueries({ queryKey: queueQuery.queryKey });
      }
      if (judgement.superLike) return post(dreamItemPath(item, "super-like"));
      // Liking an unseen result keeps it (backend/domain/dream.ts).
      if (verdict === "like")
        return post("/api/gallery/favorite", { ids: [item.id], rating: "liked" });
      const prepared = verdict === "refine" ? await mediaDraft(item, verdict, client) : undefined;
      await post(dreamItemPath(item, "keep"));
      if (prepared) {
        setDraft(prepared.draft);
        openComposer(prepared.draft.input.kind);
      }
    },
    // A verdict and its Undo run in order.
    scope: judgementScope,
    meta: { inlineError: true },
    onError: (error, judgement) => {
      if (gone(error)) return;
      failure(error);
      onFailed(judgement.card, judgement);
    },
    onSuccess: (_data, { card }) => {
      if (card.kind === "library") onLibraryJudged?.();
    },
    onSettled: () => refresh(client),
  });
}

const gone = (error: Error) => (error as Error & { status?: number }).status === 404;
const refresh = (client: QueryClient) =>
  Promise.all(
    [dreamQuery.queryKey, galleryKey, ["gallery-filters"]].map((queryKey) =>
      client.invalidateQueries({ queryKey }),
    ),
  );

/**
 * Takes a judgement and any rating it gave back together. `onFailed` takes the card off again.
 */
export function useUndoJudgement(
  onFailed: (judgement: Judgement) => void,
  onGone: (card: DeckCard) => void,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ card, verdict }: Judgement) => {
      if (card.kind === "library")
        return post(libraryReviewPath(card.item), {
          reviewed: false,
          ...(verdict !== "keep" && { rating: card.item.rating ?? null }),
        });
      await post("/api/dream/undo", {
        ids: cardIds(card),
        ...(card.kind === "set" && { setId: card.setId }),
        ...(card.kind === "dream" && verdict === "like" && { rating: card.item.rating ?? null }),
      });
    },
    scope: judgementScope,
    meta: { inlineError: true },
    onError: (error, judgement) => {
      if (gone(error)) return onGone(judgement.card);
      failure(error);
      onFailed(judgement);
    },
    onSettled: (_data, _error, { card }) =>
      Promise.all([
        refresh(client),
        card.kind === "library" && client.invalidateQueries({ queryKey: galleryReviewKey }),
      ]),
  });
}
