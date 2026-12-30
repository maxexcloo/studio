import { useMutation, useQuery } from "@tanstack/solid-query";
import { createSignal } from "solid-js";

import { api, StudioError } from "../api/client";
import { displayUrl, posterUrl } from "../api/media";
import type {
  DreamAllocationInput,
  DreamCard,
  DreamFeedbackInput,
  DreamPersonal,
  StudioResponse,
} from "../api/types.gen";
import { infiniteQueryOptions, queryOptions } from "../data/cache/options";
import { refreshDiscards } from "../data/items/media";
// Dream: its cache keys and reads, deck counts and state, and the card deck per kind.
import { onAccountReset } from "../lib/saved/account-reset";
import { queryClient } from "./client";

export type DreamState = StudioResponse<"GET /api/plugins/dream/state">;
export type DreamCards = StudioResponse<"GET /api/plugins/dream/cards">;
export type DreamKind = "image" | "video";
/** What the deck shows: a kind or both (`""`), its filters (`""` for any) and its order. */
export type DeckView = {
  kind: DreamKind | "";
  aspect: string;
  family: string;
  format: string;
  length: string;
  lora: string;
  source: string;
  model: string;
  project: string;
  sort: "mixed" | "newest" | "oldest";
  seed: string;
};

// Every key starts with ["plugin", "dream"], so one invalidation of `all` refreshes Dream.
export const dreamKeys = {
  all: ["plugin", "dream"],
  cards: ["plugin", "dream", "cards"],
  chats: ["plugin", "dream", "chats"],
  changes: (id: number) => ["plugin", "dream", "projects", id, "changes"] as const,
  count: ["plugin", "dream", "count"],
  estimate: (hours = "") => ["plugin", "dream", "estimate", hours] as const,
  inbox: ["plugin", "dream", "inbox"],
  likeRates: ["plugin", "dream", "like-rates"],
  morning: ["plugin", "dream", "morning"],
  quality: ["plugin", "dream", "quality"],
  project: (id: number) => ["plugin", "dream", "projects", id] as const,
  projects: ["plugin", "dream", "projects"],
  results: (id: number) => ["plugin", "dream", "projects", id, "results"] as const,
  sources: (id: number) => ["plugin", "dream", "projects", id, "sources"] as const,
  state: ["plugin", "dream", "state"],
} as const;

/** When each card's latest event arrived, which a count fetched after it includes. */
export const cardSeen = new Map<number, number>();
/** Cards an event reported no longer ready, which a mixed deck drops though no refetch lists them. */
export const cardGone = new Set<number>();

export const dreamQueries = {
  cards: ({
    kind,
    aspect,
    family,
    format,
    length,
    lora,
    source,
    model,
    project,
    sort,
    seed,
  }: DeckView) =>
    queryOptions({
      // A mixed deck keeps one seeded order until Mixed is chosen again.
      queryFn: () =>
        api.request("GET /api/plugins/dream/cards", {
          query: {
            kind,
            aspect,
            family,
            format,
            length,
            lora,
            source,
            model,
            project,
            sort,
            seed: sort === "mixed" ? seed : undefined,
          },
        }),
      queryKey: [
        ...dreamKeys.cards,
        kind,
        aspect,
        family,
        format,
        length,
        lora,
        source,
        model,
        project,
        sort,
        sort === "mixed" ? seed : "",
      ],
    }),
  /**
   * Ready, pending and failed feed cards per kind, and ready comparisons; ready ones are the unseen.
   * `asOf` is when the fetch began, so a change Studio saved before then is counted.
   */
  count: () =>
    queryOptions({
      queryFn: async () => {
        const asOf = performance.now();
        return { ...(await api.request("GET /api/plugins/dream/count")), asOf };
      },
      queryKey: dreamKeys.count,
    }),
  /** About how many items a day Dream makes in the given hours, or in its own. */
  estimate: (hours?: string) =>
    queryOptions({
      placeholderData: (before: StudioResponse<"GET /api/plugins/dream/estimate"> | undefined) =>
        before,
      queryFn: () => api.request("GET /api/plugins/dream/estimate", { query: { window: hours } }),
      queryKey: dreamKeys.estimate(hours),
      staleTime: 0,
    }),
  /** How often recent likes and discards liked each model's and LoRA's results. */
  likeRates: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/like-rates"),
      queryKey: dreamKeys.likeRates,
    }),
  /** Morning Picks, which Studio builds when first read after the background window. */
  morning: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/morning"),
      queryKey: dreamKeys.morning,
    }),
  /** Every account's checked Dream images by model; each check changes it, so each visit rereads it. */
  quality: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/quality"),
      queryKey: dreamKeys.quality,
      staleTime: 0,
    }),
  state: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/state"),
      queryKey: dreamKeys.state,
    }),
  // Its views beyond the deck: projects and the Inbox.
  changes: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/dream/projects/{id}/changes", {
          params: { id: String(id) },
        }),
      queryKey: dreamKeys.changes(id),
    }),
  /** The chats attached to projects. */
  chats: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/chats"),
      queryKey: dreamKeys.chats,
    }),
  inbox: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/inbox", { query: { status: "pending" } }),
      queryKey: dreamKeys.inbox,
    }),
  project: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/dream/projects/{id}", { params: { id: String(id) } }),
      queryKey: dreamKeys.project(id),
    }),
  projects: () =>
    queryOptions({
      queryFn: () => api.request("GET /api/plugins/dream/projects"),
      queryKey: dreamKeys.projects,
    }),
  /** The deleted projects, which Undo brings back. */
  deletedProjects: () =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/dream/projects", { query: { archived: "true" } }),
      queryKey: [...dreamKeys.projects, "deleted"],
    }),
  results: (id: number) =>
    infiniteQueryOptions({
      getNextPageParam: pageOf,
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        api.request("GET /api/plugins/dream/projects/{id}/results", {
          params: { id: String(id) },
          query: { cursor: pageParam },
        }),
      queryKey: dreamKeys.results(id),
    }),
  /** What was added to a project from Civitai, Reddit or the gallery, newest first. */
  sources: (id: number) =>
    queryOptions({
      queryFn: () =>
        api.request("GET /api/plugins/dream/projects/{id}/sources", { params: { id: String(id) } }),
      queryKey: dreamKeys.sources(id),
    }),
};

const pageOf = (page: { nextCursor?: string }) => page.nextCursor || undefined;

export const useDreamState = () => useQuery(() => dreamQueries.state());
export const useCards = (view: () => DeckView) =>
  useQuery(() => ({
    ...dreamQueries.cards(view()),
    select: (r) => (r.cards ?? []).filter((c) => c.status === "ready"),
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
onAccountReset(() => {
  cardGone.clear();
  cardSeen.clear();
  lanes.clear();
  setChanges([]);
});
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
        refreshDiscards(queryClient);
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
