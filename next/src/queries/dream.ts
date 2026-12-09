// Dream: deck counts and state, the card deck per kind, projects, suggestions and past results.
// Verdicts leave the deck at once and come back on failure or Undo.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/solid-query";
import type {
  DreamCard,
  DreamFeedbackInput,
  DreamPersonalInput,
  DreamProjectInputInput,
} from "studio-web/types";

import { api } from "../api/client";
import type { Media } from "../api/media";
import { queryClient } from "./client";
import { onEvent } from "./events";
import { keys } from "./keys";

export type DreamKind = "image" | "video";
const k = {
  count: [...keys.dream, "count"],
  state: [...keys.dream, "state"],
  cards: (kind: DreamKind) => [...keys.dream, "cards", kind],
  cardMedia: (ids: number[]) => [...keys.dream, "media", ids.join(",")],
  projects: [...keys.dream, "projects"],
  results: (id: number) => [...keys.dream, "results", id],
  inbox: [...keys.dream, "inbox"],
  past: (kind: DreamKind, choice: string) => [...keys.dream, "past", kind, choice],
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
    queryKey: [...keys.dream, "parent", id()],
    queryFn: () =>
      api.request("GET /api/media/{id}", { params: { id: String(id()) } }) as Promise<Media>,
  }));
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
    queryKey: [...keys.dream, "keep-rates"],
    queryFn: () => api.request("GET /api/plugins/dream/keep-rates"),
  }));

export const useProjects = () =>
  useQuery(() => ({
    queryKey: k.projects,
    queryFn: async () => (await api.request("GET /api/plugins/dream/projects")).projects ?? [],
  }));
export const useProjectResults = (id: () => number) =>
  useQuery(() => ({
    queryKey: k.results(id()),
    queryFn: async () =>
      (
        await api.request("GET /api/plugins/dream/projects/{id}/results", {
          params: { id: String(id()) },
        })
      ).cards ?? [],
  }));
const refreshProjects = () => queryClient.invalidateQueries({ queryKey: k.projects });
export const useSaveProject = () =>
  useMutation(() => ({
    mutationFn: ({ id, input }: { id?: number; input: DreamProjectInputInput }) =>
      id
        ? api.request("PUT /api/plugins/dream/projects/{id}", {
            params: { id: String(id) },
            body: input,
          })
        : api.request("POST /api/plugins/dream/projects", { body: input }),
    onSettled: refreshProjects,
  }));
export const useDeleteProject = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/dream/projects/{id}", { params: { id: String(id) } }),
    onSettled: refreshProjects,
  }));

export const useProposals = () =>
  useQuery(() => ({
    queryKey: k.inbox,
    queryFn: async () =>
      (await api.request("GET /api/plugins/dream/inbox", { query: { status: "pending" } }))
        .proposals ?? [],
  }));
const refreshInbox = () =>
  Promise.all([queryClient.invalidateQueries({ queryKey: k.inbox }), refreshProjects()]);
export const useSuggest = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/inbox/suggest"),
    onSettled: refreshInbox,
  }));
export const useClearInbox = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/inbox/clear", { body: {} }),
    onSettled: refreshInbox,
  }));
export const useDecide = () =>
  useMutation(() => ({
    mutationFn: ({
      id,
      action,
      reason,
      draft,
    }: {
      id: number;
      action: "accept" | "dismiss";
      reason?: string;
      draft?: DreamProjectInputInput;
    }) =>
      api.request("PUT /api/plugins/dream/inbox/{id}/decision", {
        params: { id: String(id) },
        body: { action, reason, draft },
      }),
    onSettled: refreshInbox,
  }));
export const useUndoDecision = () =>
  useMutation(() => ({
    mutationFn: (id: number) =>
      api.request("DELETE /api/plugins/dream/inbox/{id}/decision", { params: { id: String(id) } }),
    onSettled: refreshInbox,
  }));

export const usePast = (kind: () => DreamKind, choice: () => string) =>
  useInfiniteQuery(() => ({
    queryKey: k.past(kind(), choice()),
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      api.request("GET /api/plugins/dream/past", {
        query: {
          kind: kind(),
          ...(choice() && { choice: choice() }),
          ...(pageParam && { cursor: pageParam }),
        },
      }),
    getNextPageParam: (last) => last.nextCursor || undefined,
  }));
const refreshPast = () => queryClient.invalidateQueries({ queryKey: [...keys.dream, "past"] });
export const useAcceptDiscard = () =>
  useMutation(() => ({
    mutationFn: (mediaId: number) =>
      api.request("POST /api/plugins/dream/discarded/{id}/accept", {
        params: { id: String(mediaId) },
      }),
    onSettled: refreshPast,
  }));
export const useDeleteDiscards = () =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/plugins/dream/discarded"),
    onSettled: refreshPast,
  }));

onEvent("dream.state", () => void refreshCounts());
onEvent("dream.card", () => {
  void refreshCounts();
  void queryClient.invalidateQueries({ queryKey: [...keys.dream, "cards"] });
});
onEvent("dream.project", () => void refreshProjects());
onEvent("dream.proposal", () => void refreshInbox());

/** AI Suggest for a project's Avoid field, from its brief. */
export const suggestAvoid = async (brief: string) =>
  (
    await api.request("POST /api/plugins/chat/assistant", {
      body: { action: "avoid", model: "", prompt: brief },
    })
  ).text ?? "";
