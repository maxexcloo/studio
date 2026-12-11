import { useMutation } from "@tanstack/react-query";
import { StudioError, api } from "studio-web";

import type { DeckCard } from "./deck";
import { type Judgement, dreamFeedback } from "./verdicts";

/** A verdict and its Undo run in order. */
const scope = { id: "dream-judgements" };
/** How many new seeds Variations queues. */
export const variationCount = 4;

const gone = (error: Error) => error instanceof StudioError && error.status === 404;
const mediaParams = (card: DeckCard) => ({ id: card.members[0]!.id });
const cardParams = (card: DeckCard) => ({ id: String(card.card!.id) });

/**
 * Sends a judgement. A Dream card's verdict keeps, likes or dislikes its results; a gallery item
 * under Review is liked, disliked, or skipped (left unrated, marked reviewed). A card gone
 * since it was drawn just leaves the deck; other failures put it back.
 */
export function useJudge(onFailed: (judgement: Judgement) => void) {
  return useMutation({
    mutationFn: async (judgement: Judgement): Promise<unknown> => {
      const { card, action } = judgement;
      if (card.kind === "library")
        return action === "keep"
          ? api.request("PATCH /api/media/{id}/marks", {
              body: { review: "reviewed" },
              params: mediaParams(card),
            })
          : api.request("PUT /api/media/{id}/verdict", {
              body: { verdict: action === "dislike" ? "dislike" : "like" },
              params: mediaParams(card),
            });
      if (action === "more")
        return api.request("POST /api/plugins/dream/cards/{id}/more", {
          body: {},
          params: cardParams(card),
        });
      if (action === "variations")
        return api.request("POST /api/plugins/dream/cards/{id}/variations", {
          body: { count: variationCount },
          params: cardParams(card),
        });
      // A card decided elsewhere already (409) just leaves the deck.
      return api
        .request("PUT /api/plugins/dream/cards/{id}/verdict", {
          body: dreamFeedback(judgement),
          params: cardParams(card),
        })
        .catch((error: unknown) => {
          if (!(error instanceof StudioError && error.status === 409)) throw error;
        });
    },
    scope,
    onError: (error, judgement) => {
      if (!gone(error)) onFailed(judgement);
    },
  });
}

/** Takes a judgement back: the card's results leave the gallery and it returns to the deck. */
export function useUndoJudgement(onFailed: (judgement: Judgement) => void) {
  return useMutation({
    mutationFn: async ({ card, action }: Judgement): Promise<unknown> =>
      card.kind === "library"
        ? action === "keep"
          ? api.request("PATCH /api/media/{id}/marks", {
              body: { review: "pending" },
              params: mediaParams(card),
            })
          : api.request("DELETE /api/media/{id}/verdict", { params: mediaParams(card) })
        : api.request("DELETE /api/plugins/dream/cards/{id}/verdict", {
            params: cardParams(card),
          }),
    scope,
    onError: (error, judgement) => {
      if (!gone(error)) onFailed(judgement);
    },
  });
}
