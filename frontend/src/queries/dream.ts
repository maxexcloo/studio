// Dream: deck counts and state and the card deck per kind.
import { useMutation, useQuery } from "@tanstack/solid-query";
import { createSignal } from "solid-js";

import { api, StudioError } from "../api/client";
import { displayUrl, fileUrl, posterUrl } from "../api/media";
import type {
  DreamAllocationInput,
  DreamCard,
  DreamFeedbackInput,
  DreamPersonalInput,
} from "../api/types.gen";
import {
  cardSeen,
  dreamKeys,
  dreamQueries,
  type DreamCards,
  type DreamKind,
} from "../data/plugins/dream/queries";
import { queryClient } from "./client";

export type { DreamKind };
const refreshCounts = () =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: dreamKeys.count }),
    queryClient.invalidateQueries({ queryKey: dreamKeys.state }),
  ]);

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

/** Puts a card back on top of its deck's cached cards, unless they hold it already. */
export const restoreCard = (card: DreamCard) =>
  queryClient.setQueryData<DreamCards>(
    dreamQueries.cards(card.kind as DreamKind).queryKey,
    (list) =>
      list && {
        ...list,
        cards: list.cards?.some((c) => c.id === card.id)
          ? list.cards
          : [card, ...(list.cards ?? [])],
      },
  );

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

/** Cards ready and comparisons waiting, for the tab badges, with this session's verdicts at once. */
export function useDreamCount() {
  const count = useQuery(() => dreamQueries.count());
  return {
    get data() {
      const data = count.data;
      const pending = changes().filter((c) => !counted(c, data.asOf));
      if (!pending.length) return data;
      const next = { ...data, image: { ...data.image }, video: { ...data.video } };
      for (const c of pending) next[c.kind].ready = Math.max(0, next[c.kind].ready + c.by);
      return next;
    },
  };
}

/** Each item's verdict and Undo run in order; different items' run at once. */
const lanes = new Map<string, Promise<unknown>>();
function inLane(key: string, request: () => Promise<unknown>) {
  const sent = (lanes.get(key) ?? Promise.resolve()).then(request, request);
  lanes.set(
    key,
    sent.catch(() => {}),
  );
  return sent;
}
function send(card: DreamCard, by: number, request: () => Promise<unknown>) {
  const change: Change = { id: card.id, kind: card.kind as DreamKind, by, made: performance.now() };
  setChanges((all) => [...all, change]);
  return inLane(`card:${card.id}`, request).then(
    () => {
      change.settled = performance.now();
      void queryClient.invalidateQueries({ queryKey: dreamKeys.count });
    },
    (error: unknown) => {
      setChanges((all) => all.filter((c) => c !== change));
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
