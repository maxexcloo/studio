// Dream's deck over the Dream plugin: the active cards, the account's Dream state and the verdicts.
// Dream events keep both queries current (studio-web's Dream plugin); a verdict drops its card at
// once so the next one shows without waiting for the event.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  type DreamCard,
  type DreamCards,
  dreamKeys,
  dreamQueries,
  queries,
  useSubmitJob,
} from "studio-web";

/** Accept keeps the card's media; Like keeps it and asks Dream for more like it. */
export type Verdict = "accept" | "like" | "pass";
const ACTIONS: Record<Verdict, string> = { accept: "keep", like: "love", pass: "pass" };

/** Reasons a card can be flagged with; the flag is a review note and passes the card. */
export const FLAGS = ["Not My Taste", "Seen Too Often", "Broken Image", "Wrong Subject"];

/** The card's media, in order; a set or comparison has several. */
export const mediaOf = (card: DreamCard) => (card.jobs ?? []).flatMap((job) => job.mediaIds ?? []);

/** The card's title: the prompt's first clause. */
export const titleOf = (card: DreamCard) =>
  card.prompt.split(/[.,\n]/, 1)[0]?.trim() || "Untitled Dream";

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

/** The active deck: the first ready card is shown; pending and failed ones wait behind it. */
export function useDeck(enabled: boolean) {
  const cards = useQuery({ ...dreamQueries.cards(), enabled });
  const state = useQuery({ ...dreamQueries.state(), enabled });
  const list = cards.data?.cards ?? [];
  const ready = list.filter((card) => card.status === "ready");
  return {
    cards,
    current: ready[0],
    failed: list.filter((card) => card.status === "failed").length,
    next: ready[1],
    pending: list.filter((card) => card.status === "pending" || card.status === "generating")
      .length,
    state,
  };
}

const settle = (client: ReturnType<typeof useQueryClient>) => () =>
  Promise.all([
    client.invalidateQueries({ queryKey: dreamKeys.cards }),
    client.invalidateQueries({ queryKey: dreamKeys.state }),
  ]);

export function useDreamActions() {
  const client = useQueryClient();
  const submit = useSubmitJob();
  const models = useQuery(queries.models());
  const params = (card: DreamCard) => ({ id: String(card.id) });

  const verdict = useMutation({
    mutationFn: ({ card, verdict }: { card: DreamCard; verdict: Verdict }) =>
      api.request("PUT /api/plugins/dream/cards/{id}/verdict", {
        body: { action: ACTIONS[verdict] },
        params: params(card),
      }),
    onMutate: ({ card }) => {
      const previous = client.getQueryData<DreamCards>(dreamKeys.cards);
      client.setQueryData<DreamCards>(
        dreamKeys.cards,
        (page) =>
          page && { ...page, cards: (page.cards ?? []).filter((each) => each.id !== card.id) },
      );
      return { previous };
    },
    onError: (_error, _vote, context) => client.setQueryData(dreamKeys.cards, context?.previous),
    onSettled: settle(client),
  });

  /** Withdraws the card's verdict: kept media leave the gallery and the card returns. */
  const undo = useMutation({
    mutationFn: (card: DreamCard) =>
      api.request("DELETE /api/plugins/dream/cards/{id}/verdict", { params: params(card) }),
    onSettled: settle(client),
  });

  const flag = useMutation({
    mutationFn: async ({ card, reason }: { card: DreamCard; reason: string }) => {
      await api.request("PUT /api/plugins/dream/cards/{id}/review", {
        body: { note: reason, score: 1 },
        params: params(card),
      });
    },
  });

  const pause = useMutation({
    mutationFn: (paused: boolean) =>
      api.request(paused ? "POST /api/plugins/dream/pause" : "POST /api/plugins/dream/resume"),
    onSettled: settle(client),
  });

  const retry = useMutation({
    mutationFn: () => api.request("POST /api/plugins/dream/retry"),
    onSettled: settle(client),
  });

  /** The first video model Studio offers, for Animate. */
  const videoModel = models.data?.data?.find((model) => model.capabilities.kind === "video")?.id;

  /** Animates the card's first image into a video in Create, from the image as its first frame. */
  /** Calls `onQueued` once Studio has accepted the job. */
  const animate = (card: DreamCard, onQueued: () => void) => {
    const [first] = mediaOf(card);
    if (!videoModel || first === undefined || card.kind !== "image") return false;
    submit.mutate(
      {
        kind: "video",
        model: videoModel,
        parentId: first,
        request: { prompt: card.prompt, referenceIds: [first] },
      },
      { onSuccess: onQueued },
    );
    return true;
  };

  return { animate, canAnimate: Boolean(videoModel), flag, pause, retry, undo, verdict };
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
