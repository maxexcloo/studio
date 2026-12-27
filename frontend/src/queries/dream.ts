// Dream: deck counts and state and the card deck per kind.
import { useMutation, useQuery } from "@tanstack/solid-query";
import { createSignal } from "solid-js";

import { api, StudioError } from "../api/client";
import { displayUrl, posterUrl } from "../api/media";
import type {
  DreamAllocationInput,
  DreamCard,
  DreamFeedbackInput,
  DreamPersonal,
} from "../api/types.gen";
import {
  cardSeen,
  dreamKeys,
  dreamQueries,
  type DeckView,
  type DreamKind,
} from "../data/plugins/dream/queries";
import { queryClient } from "./client";

export type { DeckView, DreamKind };

export const useDreamState = () => useQuery(() => dreamQueries.state());
export const useCards = (view: () => DeckView) =>
  useQuery(() => ({
    ...dreamQueries.cards(view()),
    select: (r) =>
      view().status === "discarded"
        ? (r.cards ?? [])
        : (r.cards ?? []).filter((c) => c.status === "ready"),
  }));
/** What the deck's ready cards differ by, for its Filters. */
export const useDeckFacets = (view: () => DeckView) =>
  useQuery(() => ({ ...dreamQueries.cards(view()), select: (r) => r.facets }));
/** The ready cards response as a whole, including matching total and loaded cards. */
export const useDeckPage = (view: () => DeckView) => useQuery(() => dreamQueries.cards(view()));

/** The gallery items behind a card's takes, in take order. */
export const mediaOf = (card: DreamCard) => (card.jobs ?? []).flatMap((j) => j.media ?? []);
/** Loads the stills of the cards behind this one, and what an edit was made from, so each shows at once. */
export function prefetchCards(next: DreamCard[]) {
  for (const card of next)
    for (const m of [...mediaOf(card), ...(card.parent ? [card.parent] : [])]) {
      const still = new Image();
      still.fetchPriority = "low";
      still.src = m.kind === "video" ? posterUrl(m) : displayUrl(m);
    }
}

/** Already decided or gone elsewhere: the deck moves on quietly. */
export const isDecided = (error: unknown) =>
  error instanceof StudioError && (error.status === 404 || error.status === 409);

/**
 * A verdict (-1 ready) or Undo (+1) sent but maybe not yet in the cached count. Studio has saved it
 * once its request settles or its card's event arrives, so a count fetched after that includes it.
 */
type Change = { id: number; kind: DreamKind; by: number; made: number; settled?: number };
const [changes, setChanges] = createSignal<Change[]>([]);
const counted = (c: Change, asOf: number) => {
  const seen = cardSeen.get(c.id);
  return (
    Math.min(c.settled ?? Infinity, seen !== undefined && seen > c.made ? seen : Infinity) <= asOf
  );
};

/**
 * Cards ready per kind, comparisons and sets among them as the deck deals them, for the badges,
 * with this session's verdicts at once.
 */
export function useDreamCount() {
  const count = useQuery(() => dreamQueries.count());
  return {
    get isSuccess() {
      return count.isSuccess;
    },
    get data() {
      const data = count.data;
      const pending = changes().filter((c) => !counted(c, data.asOf));
      const ready = (kind: DreamKind) =>
        Math.max(
          0,
          pending.reduce(
            (n, c) => (c.kind === kind ? n + c.by : n),
            data[kind].ready + data[kind].comparisons,
          ),
        );
      return {
        ...data,
        image: { ...data.image, ready: ready("image") },
        video: { ...data.video, ready: ready("video") },
      };
    },
  };
}

/** Each item's verdict and Undo run in order; different items' run at once. */
const lanes = new Map<string, Promise<unknown>>();
function inLane(key: string, request: () => Promise<unknown>) {
  const sent = (lanes.get(key) ?? Promise.resolve()).then(request, request);
  const settled = sent.catch(() => {});
  lanes.set(key, settled);
  void settled.finally(() => {
    if (lanes.get(key) === settled) lanes.delete(key);
  });
  return sent;
}
function send(card: DreamCard, by: number, request: () => Promise<unknown>) {
  const delta = card.status === "ready" ? by : 0;
  const change: Change = {
    id: card.id,
    kind: card.kind as DreamKind,
    by: delta,
    made: performance.now(),
  };
  if (delta !== 0) setChanges((all) => [...all, change]);
  return inLane(`card:${card.id}`, request).then(
    () => {
      change.settled = performance.now();
      void queryClient.invalidateQueries({ queryKey: dreamKeys.count });
      if (card.status !== "ready") {
        void queryClient.invalidateQueries({ queryKey: dreamKeys.cards });
        void queryClient.invalidateQueries({ queryKey: dreamKeys.past });
      }
    },
    (error: unknown) => {
      if (delta !== 0) setChanges((all) => all.filter((c) => c !== change));
      throw error;
    },
  );
}

/**
 * Sends a verdict the deck has already applied. These are plain requests rather than mutations: a
 * mutation's transaction would hold the deck and its counts until Studio answered.
 */
export const sendVerdict = (card: DreamCard, verdict: DreamFeedbackInput) =>
  send(card, -1, () =>
    api.request("PUT /api/plugins/dream/cards/{id}/verdict", {
      params: { id: String(card.id) },
      body: verdict,
    }),
  );
export const sendUndo = (card: DreamCard) =>
  send(card, 1, () =>
    api.request("DELETE /api/plugins/dream/cards/{id}/verdict", {
      params: { id: String(card.id) },
    }),
  );
const steer = ({ card, mediaId }: { card: DreamCard; mediaId: number }) =>
  api.request("POST /api/plugins/dream/cards/{id}/more", {
    params: { id: String(card.id) },
    body: { mediaId },
  });
/** More Like This steers Dream's next ideas toward the shown take. */
export const useSteerDream = () => useMutation(() => ({ mutationFn: steer }));
/** The same from Morning Picks, which has already taken the card off, as a verdict does. */
export const sendMore = (card: DreamCard, mediaId: number) =>
  send(card, -1, () => steer({ card, mediaId }));
export const useVariations = () =>
  useMutation(() => ({
    mutationFn: ({ card, mediaId }: { card: DreamCard; mediaId: number }) =>
      api.request("POST /api/plugins/dream/cards/{id}/variations", {
        params: { id: String(card.id) },
        body: { count: 4, mediaId },
      }),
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
  }));
export const useResetLimit = () =>
  useMutation(() => ({
    mutationFn: (kind: DreamKind) =>
      api.request("POST /api/plugins/dream/reset-limit", { body: { kind } }),
  }));
/** Withdraws every failed card rather than retrying it; dream.card events update the deck and counts. */
export const useWithdrawFailed = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/plugins/dream/failed/withdraw"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: dreamKeys.all }),
  }));
export const useSaveDreamSettings = () =>
  useMutation(() => ({
    mutationFn: (patch: Partial<DreamPersonal>) =>
      api.request("PUT /api/plugins/dream/settings", { body: patch }),
  }));
export const useSaveAllocation = () =>
  useMutation(() => ({
    mutationFn: (body: DreamAllocationInput) =>
      api.request("PUT /api/plugins/dream/allocation", { body }),
  }));
/** Notes a visit, quietly if it fails; projects count what arrived since the visit before. */
export const recordVisit = () =>
  api
    .request("POST /api/plugins/dream/visit")
    .then(() =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: dreamKeys.projects, refetchType: "none" }),
        queryClient.invalidateQueries({ queryKey: dreamKeys.morning }),
      ]),
    )
    .catch(() => {});

export const useMorning = () => useQuery(() => dreamQueries.morning());

export const useLikeRates = (enabled: () => boolean) =>
  useQuery(() => ({ ...dreamQueries.likeRates(), enabled: enabled() }));

export const useQuality = () => useQuery(() => dreamQueries.quality());

export type ReviewAction = "like" | "dislike" | "skip";
/**
 * Gallery Review: Like and Dislike star and hide an item as the gallery does; Skip leaves it unrated
 * and marks it reviewed. Undo puts it back. Sent as Dream's verdicts are, already applied.
 */
export const sendReview = ({
  id,
  action,
  undo,
}: {
  id: number;
  action: ReviewAction;
  undo?: boolean;
}) =>
  inLane(`media:${id}`, () =>
    action === "skip"
      ? api.request("PATCH /api/media/{id}/marks", {
          params: { id: String(id) },
          body: { review: undo ? "pending" : "reviewed" },
        })
      : api.request("PUT /api/media/{id}/verdict", {
          params: { id: String(id) },
          body: { verdict: undo ? "neutral" : action === "like" ? "star" : "hide" },
        }),
  );
