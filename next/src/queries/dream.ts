// Dream: deck counts and state and the card deck per kind.
// Verdicts leave the deck at once and come back on failure or Undo.
import { useMutation, useQuery } from "@tanstack/solid-query";
import type { DreamCard, DreamFeedbackInput, DreamPersonalInput } from "studio-web/types";

import { api } from "../api/client";
import type { Media } from "../api/media";
import { queryClient } from "./client";
import { onEvent } from "./events";

export type DreamKind = "image" | "video";
/** Every Dream query sits under this key. */
export const dreamRoot = ["dream"];
const k = {
  count: [...dreamRoot, "count"],
  state: [...dreamRoot, "state"],
  cards: (kind: DreamKind) => [...dreamRoot, "cards", kind],
  cardMedia: (ids: number[]) => [...dreamRoot, "media", ids.join(",")],
};
const refreshCounts = () =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: k.count }),
    queryClient.invalidateQueries({ queryKey: k.state }),
  ]);

/** Cards ready and comparisons waiting, for the tab badges. */
export const useDreamCount = () =>
  useQuery(() => ({
    queryKey: k.count,
    queryFn: () => api.request("GET /api/plugins/dream/count"),
  }));
export const useDreamState = () =>
  useQuery(() => ({
    queryKey: k.state,
    queryFn: () => api.request("GET /api/plugins/dream/state"),
  }));
export const useCards = (kind: () => DreamKind) =>
  useQuery(() => ({
    queryKey: k.cards(kind()),
    queryFn: async () =>
      (
        (await api.request("GET /api/plugins/dream/cards", { query: { kind: kind() } })).cards ?? []
      ).filter((c) => c.status === "ready"),
  }));

const cardMedia = (ids: number[]) => ({
  queryKey: k.cardMedia(ids),
  queryFn: () =>
    Promise.all(
      ids.map(
        (id) =>
          api.request("GET /api/media/{id}", { params: { id: String(id) } }) as Promise<Media>,
      ),
    ),
});
export const takeIds = (card: DreamCard) => (card.jobs ?? []).flatMap((j) => j.mediaIds ?? []);
/** The gallery items behind a card's takes, in take order. */
export const useCardMedia = (ids: () => number[]) => useQuery(() => cardMedia(ids()));
/** Loads the cards behind this one, and their first frames, so the next card is instant. */
export function prefetchCards(next: DreamCard[]) {
  for (const card of next)
    void queryClient.prefetchQuery(cardMedia(takeIds(card))).then(() => {
      for (const m of queryClient.getQueryData<Media[]>(k.cardMedia(takeIds(card))) ?? [])
        new Image().src = api.url(
          m.kind === "video" ? "GET /api/media/{id}/frame" : "GET /api/media/{id}/file",
          { params: { id: String(m.id) } },
        );
    });
}

const dropCard = (card: DreamCard) =>
  queryClient.setQueryData<DreamCard[]>(k.cards(card.kind as DreamKind), (list) =>
    list?.filter((c) => c.id !== card.id),
  );
const restoreCard = (card: DreamCard) =>
  queryClient.setQueryData<DreamCard[]>(k.cards(card.kind as DreamKind), (list = []) => [
    card,
    ...list.filter((c) => c.id !== card.id),
  ]);

/** Accept or Hide All: the card leaves at once and returns if Studio refuses. */
export const useVerdict = () =>
  useMutation(() => ({
    mutationFn: ({ card, verdict }: { card: DreamCard; verdict: DreamFeedbackInput }) =>
      api.request("PUT /api/plugins/dream/cards/{id}/verdict", {
        params: { id: String(card.id) },
        body: verdict,
      }),
    onMutate: ({ card }) => dropCard(card),
    onError: (_e, { card }) => restoreCard(card),
    onSettled: refreshCounts,
  }));
export const useUndoVerdict = () =>
  useMutation(() => ({
    mutationFn: (card: DreamCard) =>
      api.request("DELETE /api/plugins/dream/cards/{id}/verdict", {
        params: { id: String(card.id) },
      }),
    onMutate: restoreCard,
    onError: (_e, card) => dropCard(card),
    onSettled: refreshCounts,
  }));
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
/** The item a result was made from, for Original and Current. */
export const useParent = (id: () => number | undefined) =>
  useQuery(() => ({
    enabled: id() !== undefined,
    queryKey: [...dreamRoot, "parent", id()],
    queryFn: () =>
      api.request("GET /api/media/{id}", { params: { id: String(id()) } }) as Promise<Media>,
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
export const recordVisit = () => api.request("POST /api/plugins/dream/visit");

export const useKeepRates = (enabled: () => boolean) =>
  useQuery(() => ({
    enabled: enabled(),
    queryKey: [...dreamRoot, "keep-rates"],
    queryFn: () => api.request("GET /api/plugins/dream/keep-rates"),
  }));

onEvent("dream.state", () => void refreshCounts());
onEvent("dream.card", () => {
  void refreshCounts();
  void queryClient.invalidateQueries({ queryKey: [...dreamRoot, "cards"] });
});

export type ReviewAction = "like" | "dislike" | "skip";
/** Gallery Review: Like and Dislike rate an item as the gallery does; Skip leaves it unrated and marks it reviewed. Undo puts it back. */
export const useReviewJudge = () =>
  useMutation(() => ({
    mutationFn: ({ id, action, undo }: { id: number; action: ReviewAction; undo?: boolean }) =>
      action === "skip"
        ? api.request("PATCH /api/media/{id}/marks", {
            params: { id: String(id) },
            body: { review: undo ? "pending" : "reviewed" },
          })
        : api.request("PUT /api/media/{id}/verdict", {
            params: { id: String(id) },
            body: { verdict: undo ? "neutral" : action },
          }),
  }));
