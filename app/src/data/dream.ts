// Dream's deck over the Dream plugin: the active cards of one kind, the account's Dream state and
// what can be done to a card. Dream events keep the queries current (studio-web's Dream plugin); a
// verdict drops its card at once so the next one shows without waiting for the event.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  type DreamCard,
  type DreamCards,
  dreamKeys,
  type DreamKind,
  dreamQueries,
  queries,
  useSubmitJob,
} from "studio-web";
import type { DreamFeedbackInput } from "studio-web/types";

export type { DreamKind };

/** A member's verdict: Accept keeps it, Like (a super like) also teaches Dream, Pass hides it. */
export type Choice = "keep" | "like" | "pass";
/** Why a pass passed; a plain Pass is "skip". Not My Taste and a plain Pass dislike the result. */
export const PASS_REASONS: [reason: string, label: string][] = [
  ["taste", "Not My Taste"],
  ["similar", "Too Similar"],
  ["glitch", "Glitch"],
];
/** Issues a result can be reported with, as in the viewer. */
export const ISSUES = ["Anatomy", "Artefacts", "Face", "Hands", "Text", "Wrong Subject"];

/** The card's media, in order; a set or comparison has several. */
export const mediaOf = (card: DreamCard) => (card.jobs ?? []).flatMap((job) => job.mediaIds ?? []);

/** The card's title: the prompt's first clause. */
export const titleOf = (card: DreamCard) =>
  card.prompt.split(/[.,\n]/, 1)[0]?.trim() || "Untitled Dream";

/** A member's name: pair and comparison sides are letters, set members numbers. */
export const memberName = (card: DreamCard, index: number) =>
  card.format === "set" ? String(index + 1) : String.fromCharCode(65 + index);

/**
 * The verdict a card's buttons send. One choice applies to every member; per-member choices are
 * sent whole once every member has one.
 */
export function feedbackOf(
  card: DreamCard,
  choice: Choice | Record<number, Choice>,
  reason?: string,
): DreamFeedbackInput {
  if (typeof choice === "object")
    return { action: "members", members: Object.fromEntries(Object.entries(choice)), reason };
  const action = { keep: "keep", like: "love", pass: "pass" }[choice];
  return choice === "pass" ? { action, reason } : { action };
}

/**
 * Why Dream is unavailable, or undefined when it is on: `enabledPlugins` lists the server's
 * plugins, and the account's `dream` feature turns it on per account.
 */
export function useDreamOff() {
  const me = useQuery(queries.me()).data;
  if (!me) return "loading";
  if (!me.enabledPlugins?.includes("dream")) return "server";
  return me.access.features?.dream === false ? "account" : undefined;
}

export const useDreamState = (enabled = true) => useQuery({ ...dreamQueries.state(), enabled });

/** One kind's deck: the first ready card is shown; pending and failed ones wait behind it. */
export function useDeck(kind: DreamKind, enabled: boolean) {
  const cards = useQuery({ ...dreamQueries.cards(kind), enabled });
  const state = useDreamState(enabled);
  const list = cards.data?.cards ?? [];
  const ready = list.filter((card) => card.status === "ready");
  const counts = state.data?.counts[kind];
  return {
    cards,
    current: ready[0],
    failed: counts?.failed ?? 0,
    next: ready[1],
    pending: counts?.pending ?? 0,
    state,
  };
}

const params = (card: DreamCard) => ({ id: String(card.id) });

export function useDreamActions() {
  const client = useQueryClient();
  const submit = useSubmitJob();
  const models = useQuery(queries.models());
  const settle = () => client.invalidateQueries({ queryKey: dreamKeys.all });

  const verdict = useMutation({
    mutationFn: ({ body, card }: { body: DreamFeedbackInput; card: DreamCard }) =>
      api.request("PUT /api/plugins/dream/cards/{id}/verdict", { body, params: params(card) }),
    onMutate: ({ card }) => {
      const previous = client.getQueriesData<DreamCards>({ queryKey: dreamKeys.cards });
      client.setQueriesData<DreamCards>(
        { queryKey: dreamKeys.cards },
        (page) =>
          page && { ...page, cards: (page.cards ?? []).filter((each) => each.id !== card.id) },
      );
      return { previous };
    },
    onError: (_error, _vote, context) =>
      context?.previous.forEach(([key, data]) => client.setQueryData(key, data)),
    onSettled: settle,
  });

  /** Withdraws the card's verdict: kept media leave the gallery and the card returns. */
  const undo = useMutation({
    mutationFn: (card: DreamCard) =>
      api.request("DELETE /api/plugins/dream/cards/{id}/verdict", { params: params(card) }),
    onSettled: settle,
  });

  /** Reports an issue with one result, as the viewer's Report does. */
  const report = useMutation({
    mutationFn: ({ issue, media }: { issue: string; media: number }) =>
      api.request("POST /api/media/{id}/report", {
        body: { issue },
        params: { id: String(media) },
      }),
  });

  /** Keeps a single card's result and steers the next new ideas towards it. */
  const more = useMutation({
    mutationFn: (card: DreamCard) =>
      api.request("POST /api/plugins/dream/cards/{id}/more", { body: {}, params: params(card) }),
    onSettled: settle,
  });

  /** Keeps a single image card's result and queues new seeds of it as the account's own run. */
  const variations = useMutation({
    mutationFn: ({ card, count }: { card: DreamCard; count: number }) =>
      api.request("POST /api/plugins/dream/cards/{id}/variations", {
        body: { count },
        params: params(card),
      }),
    onSettled: settle,
  });

  const pause = useMutation({
    mutationFn: (paused: boolean) =>
      api.request(paused ? "POST /api/plugins/dream/pause" : "POST /api/plugins/dream/resume"),
    onSettled: settle,
  });

  const retry = useMutation({
    mutationFn: () => api.request("POST /api/plugins/dream/retry"),
    onSettled: settle,
  });

  /** The first video model Studio offers, for Animate. */
  const videoModel = models.data?.data?.find((model) => model.capabilities.kind === "video")?.id;

  /**
   * Animates an image into a video in Create, from the image as its first frame. Calls `onQueued`
   * once Studio has accepted the job.
   */
  const animate = (card: DreamCard, media: number, onQueued: () => void) => {
    if (!videoModel || card.kind !== "image") return;
    submit.mutate(
      {
        kind: "video",
        model: videoModel,
        parentId: media,
        request: { prompt: card.prompt, referenceIds: [media] },
      },
      { onSuccess: onQueued },
    );
  };

  return {
    animate,
    canAnimate: Boolean(videoModel),
    more,
    pause,
    report,
    retry,
    undo,
    variations,
    verdict,
  };
}

export type AskTurn = { content: string; role: "assistant" | "user" };

/** Asks Radiance chat about a card, with the conversation so far for context. */
export function useAskCard(card: DreamCard) {
  return useMutation({
    mutationFn: ({ history, question }: { history: AskTurn[]; question: string }) =>
      api.request("POST /api/plugins/dream/cards/{id}/ask", {
        body: { history, question },
        params: { id: String(card.id) },
      }),
  });
}

/** Where a card's idea came from, as its details name it. */
export const SOURCES: Record<string, string> = {
  animate: "Animation",
  comparison: "Comparison",
  explore: "New Idea",
  love: "From a Like",
  project: "Project",
  remaster: "Remaster",
  revisit: "Revisit",
  series: "Series",
  steer: "More Like This",
  taste: "From Your Taste",
};

/** Saves the card's own notes, which Dream reads with its other signals. */
export function useCardNotes() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ card, text }: { card: DreamCard; text: string }) =>
      api.request("PUT /api/plugins/dream/cards/{id}/notes", {
        body: { text },
        params: { id: String(card.id) },
      }),
    onSettled: () => client.invalidateQueries({ queryKey: dreamKeys.all }),
  });
}
