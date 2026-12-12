// Dream: deck counts and state and the card deck per kind.
// Verdicts leave the deck at once and come back on failure or Undo.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api, StudioError } from "../api/client";
import { displayUrl, fileUrl, posterUrl } from "../api/media";
import type {
  DreamAllocationInput,
  DreamCard,
  DreamFeedbackInput,
  DreamPersonalInput,
} from "../api/types.gen";
import {
  dreamKeys,
  dreamQueries,
  type DreamCards,
  type DreamKind,
} from "../data/plugins/dream/queries";
import { optimistic, queryClient } from "./client";

export type { DreamKind };
const refreshCounts = () =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: dreamKeys.count }),
    queryClient.invalidateQueries({ queryKey: dreamKeys.state }),
  ]);

/** Cards ready and comparisons waiting, for the tab badges. */
export const useDreamCount = () => useQuery(() => dreamQueries.count());
export const useDreamState = () => useQuery(() => dreamQueries.state());
export const useCards = (kind: () => DreamKind) =>
  useQuery(() => ({
    ...dreamQueries.cards(kind()),
    select: (r) => (r.cards ?? []).filter((c) => c.status === "ready"),
  }));

/** The gallery items behind a card's takes, in take order. */
export const mediaOf = (card: DreamCard) => (card.jobs ?? []).flatMap((j) => j.media ?? []);
export const takeIds = (card: DreamCard) => mediaOf(card).map((m) => m.id);
/** Videos kept loading ahead, by URL: the clips of the next two cards. */
const ahead = new Map<string, HTMLVideoElement>();
const AHEAD = 2;
const saving = () => {
  const c = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  return !!c?.saveData || /2g/.test(c?.effectiveType ?? "");
};
/**
 * Loads the first frames of the cards behind this one, so the next card is instant, and the
 * metadata of the next two videos so they start at once; a slow or saving connection skips them.
 */
export function prefetchCards(next: DreamCard[]) {
  for (const card of next)
    for (const m of mediaOf(card))
      new Image().src = m.kind === "video" ? posterUrl(m) : displayUrl(m);
  const wanted = saving()
    ? []
    : next
        .slice(0, AHEAD)
        .flatMap(mediaOf)
        .filter((m) => m.kind === "video")
        .map(fileUrl);
  for (const [url, video] of ahead)
    if (!wanted.includes(url)) {
      video.removeAttribute("src");
      video.load();
      ahead.delete(url);
    }
  for (const url of wanted)
    if (!ahead.has(url)) {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      video.src = url;
      ahead.set(url, video);
    }
}

const cardsKey = (card: DreamCard) => dreamQueries.cards(card.kind as DreamKind).queryKey;
const patchCards = (card: DreamCard, change: (cards: DreamCard[]) => DreamCard[]) =>
  queryClient.setQueryData<DreamCards>(
    cardsKey(card),
    (list) => list && { ...list, cards: change(list.cards ?? []) },
  );
const dropCard = (card: DreamCard) =>
  patchCards(card, (cards) => cards.filter((c) => c.id !== card.id));
const restoreCard = (card: DreamCard) =>
  patchCards(card, (cards) => [card, ...cards.filter((c) => c.id !== card.id)]);

/** Already decided or gone elsewhere: the deck moves on quietly. */
export const isDecided = (error: unknown) =>
  error instanceof StudioError && (error.status === 404 || error.status === 409);

/** A verdict and its Undo run in order. */
const judging = { id: "dream-verdicts" };
/**
 * Accept or Dislike All: the card leaves at once and returns if Studio refuses. A card decided
 * elsewhere already (409, or 404 once gone) stays gone and the deck refreshes. Either way the
 * card has no verdict of ours, so `onUndecided` takes it off the Undo list.
 */
export const useVerdict = (onUndecided: (card: DreamCard) => void) =>
  optimistic(
    useMutation(() => ({
      mutationFn: ({ card, verdict }: { card: DreamCard; verdict: DreamFeedbackInput }) =>
        api
          .request("PUT /api/plugins/dream/cards/{id}/verdict", {
            params: { id: String(card.id) },
            body: verdict,
          })
          .catch((error: unknown) => {
            if (!isDecided(error)) throw error;
            onUndecided(card);
            return queryClient.invalidateQueries({ queryKey: cardsKey(card) });
          }),
      scope: judging,
      onError: (_e, { card }) => {
        restoreCard(card);
        onUndecided(card);
      },
      onSettled: refreshCounts,
    })),
    ({ card }) => dropCard(card),
  );
/** `onFail` puts the card back on the Undo list when Studio refuses. */
export const useUndoVerdict = (onFail: (card: DreamCard) => void) =>
  optimistic(
    useMutation(() => ({
      mutationFn: (card: DreamCard) =>
        api.request("DELETE /api/plugins/dream/cards/{id}/verdict", {
          params: { id: String(card.id) },
        }),
      scope: judging,
      onError: (_e, card) => {
        dropCard(card);
        onFail(card);
      },
      onSettled: refreshCounts,
    })),
    restoreCard,
  );
/** More Like This steers Dream's next ideas toward the shown take. */
export const useMoreLikeThis = () =>
  useMutation(() => ({
    mutationFn: ({ card, mediaId }: { card: DreamCard; mediaId: number }) =>
      api.request("POST /api/plugins/dream/cards/{id}/more", {
        params: { id: String(card.id) },
        body: { mediaId },
      }),
    onSettled: refreshCounts,
  }));
export const useVariations = () =>
  useMutation(() => ({
    mutationFn: ({ card, mediaId }: { card: DreamCard; mediaId: number }) =>
      api.request("POST /api/plugins/dream/cards/{id}/variations", {
        params: { id: String(card.id) },
        body: { count: 4, mediaId },
      }),
  }));
export const askCard = (
  card: DreamCard,
  question: string,
  history: { role: string; content: string }[],
) =>
  api.request("POST /api/plugins/dream/cards/{id}/ask", {
    params: { id: String(card.id) },
    body: { question, history },
  });
export const useCardNotes = () =>
  useMutation(() => ({
    mutationFn: ({ id, text }: { id: number; text: string }) =>
      api.request("PUT /api/plugins/dream/cards/{id}/notes", {
        params: { id: String(id) },
        body: { text },
      }),
  }));

export const usePause = () =>
  useMutation(() => ({
    mutationFn: (pause: boolean) =>
      pause
        ? api.request("POST /api/plugins/dream/pause")
        : api.request("POST /api/plugins/dream/resume"),
    onSettled: refreshCounts,
  }));
export const useResetLimit = () =>
  useMutation(() => ({
    mutationFn: (kind: DreamKind) =>
      api.request("POST /api/plugins/dream/reset-limit", { body: { kind } }),
    onSettled: refreshCounts,
  }));
export const useRetryFailed = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/retry"),
    onSettled: refreshCounts,
  }));
export const useSaveDreamSettings = () =>
  useMutation(() => ({
    mutationFn: (patch: Partial<DreamPersonalInput>) =>
      api.request("PUT /api/plugins/dream/settings", { body: patch }),
    onSettled: refreshCounts,
  }));
export const useSaveAllocation = () =>
  useMutation(() => ({
    mutationFn: (body: DreamAllocationInput) =>
      api.request("PUT /api/plugins/dream/allocation", { body }),
    onSettled: refreshCounts,
  }));
/** Notes a visit; projects count what arrived since the visit before. */
export const recordVisit = () =>
  api
    .request("POST /api/plugins/dream/visit")
    .then(() =>
      queryClient.invalidateQueries({ queryKey: dreamKeys.projects, refetchType: "none" }),
    );

export const useKeepRates = (enabled: () => boolean) =>
  useQuery(() => ({ ...dreamQueries.keepRates(), enabled: enabled() }));

export type ReviewAction = "like" | "dislike" | "skip";
/** Gallery Review: Like and Dislike star and hide an item as the gallery does; Skip leaves it unrated and marks it reviewed. Undo puts it back. */
export const useReviewJudge = (
  onFail: (id: number, action: ReviewAction, undo?: boolean) => void,
) =>
  useMutation(() => ({
    mutationFn: ({ id, action, undo }: { id: number; action: ReviewAction; undo?: boolean }) =>
      action === "skip"
        ? api.request("PATCH /api/media/{id}/marks", {
            params: { id: String(id) },
            body: { review: undo ? "pending" : "reviewed" },
          })
        : api.request("PUT /api/media/{id}/verdict", {
            params: { id: String(id) },
            body: { verdict: undo ? "neutral" : action === "like" ? "star" : "hide" },
          }),
    scope: { id: "review-verdicts" },
    onError: (e, { id, action, undo }) => isDecided(e) || onFail(id, action, undo),
  }));
