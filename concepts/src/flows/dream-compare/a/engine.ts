// A simulated Dream engine: a buffered stream of cards made from synthetic media, optimistic
// verdicts with undo, a daily quota and every non-ready state. No network.
import { useEffect, useState } from "react";

import { catalogue, type MediaItem } from "@/media/catalogue";

export type Variant = { item: MediaItem; model: string };
export type CardKind = "pair" | "set" | "single";
export type Card = {
  id: string;
  idea: string;
  kind: CardKind;
  /** Why Studio made it, shown on the card. */
  reason: string;
  variants: Variant[];
};
export type Rating = "keep" | "pass";
export type Outcome =
  | { type: "keep" | "love" | "neither" | "pass" | "skip" | "tie" }
  | { ratings: Record<string, Rating>; type: "rated" }
  | { type: "winner"; winner: Variant };
export type Status = "dreaming" | "failed" | "offline" | "paused" | "quota";
export type Toast = { id: number; text: string };

const MODELS = ["Radiance XL", "Radiance Turbo", "Flux Dev", "Wan Video"];
const THEMES = ["warmer light", "cooler palettes", "wide landscapes", "close textures", "night"];
const BUFFER = 3;
const MAKE_MS = 1800;
const TOAST_MS = 5000;
/** Verdicts before Dream starts exploring beyond what you keep. */
export const WARM_UP = 5;

const pick = <T>(list: T[], index: number) => list[index % list.length] as T;

function makeCard(n: number): Card {
  const kind: CardKind = n % 5 === 2 ? "pair" : n % 7 === 5 ? "set" : "single";
  const count = { pair: 2, set: 4, single: 1 }[kind];
  const variants = Array.from({ length: count }, (_, index) => ({
    item: pick(catalogue, n * 3 + index),
    model: pick(MODELS, n + index),
  }));
  const lead = variants[0]?.item.title ?? "";
  const reason = {
    pair: "Comparing two models on the same idea",
    set: `Trying ${count} takes on ${pick(THEMES, n)}`,
    single: n % 2 ? `Exploring ${pick(THEMES, n)}` : `Close to pieces you kept`,
  }[kind];
  return { id: `dream-${n}`, idea: `${lead}, ${pick(THEMES, n + 1)}`, kind, reason, variants };
}

function variationsOf(card: Card): Card {
  const base = card.variants[0]?.item ?? pick(catalogue, 0);
  const at = catalogue.indexOf(base);
  return {
    id: `${card.id}-variations-${Date.now()}`,
    idea: `Variations of ${base.title}`,
    kind: "set",
    reason: "You loved this, so these come first",
    variants: [0, 1, 2, 3].map((offset) => ({
      item: pick(catalogue, at + offset),
      model: pick(MODELS, offset),
    })),
  };
}

export function describe(outcome: Outcome) {
  switch (outcome.type) {
    case "keep":
      return "Kept in Gallery";
    case "love":
      return "Loved; variations are next";
    case "neither":
      return "Neither kept";
    case "pass":
      return "Passed";
    case "rated":
      return `Rated ${Object.keys(outcome.ratings).length} of the set`;
    case "skip":
      return "Skipped";
    case "tie":
      return "Kept both as a tie";
    case "winner":
      return `${outcome.winner.model} wins`;
  }
}

export function useDream() {
  const [queue, setQueue] = useState<Card[]>(() => [0, 1, 2].map(makeCard));
  const [made, setMade] = useState(BUFFER);
  const [limit, setLimit] = useState(40);
  const [status, setStatus] = useState<Status>("dreaming");
  const [history, setHistory] = useState<{ card: Card; outcome: Outcome }[]>([]);
  const [learnt, setLearnt] = useState(0);
  const [toast, setToast] = useState<Toast>();
  const [kept, setKept] = useState(0);

  const state: Status = status === "dreaming" && made >= limit ? "quota" : status;
  const making = state === "dreaming" && queue.length < BUFFER;

  // Refill one card at a time while dreaming; each arrival schedules the next.
  useEffect(() => {
    if (!making) return;
    const timer = window.setTimeout(() => {
      setQueue((current) => [...current, makeCard(made)]);
      setMade(made + 1);
    }, MAKE_MS);
    return () => window.clearTimeout(timer);
  }, [making, made]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const verdict = (card: Card, outcome: Outcome) => {
    setQueue((current) => {
      const rest = current.filter((candidate) => candidate.id !== card.id);
      return outcome.type === "love" ? [variationsOf(card), ...rest] : rest;
    });
    setHistory((current) => [...current, { card, outcome }]);
    setLearnt((count) => count + 1);
    if (["keep", "love", "tie", "winner"].includes(outcome.type)) setKept((count) => count + 1);
    setToast({ id: Date.now(), text: describe(outcome) });
  };

  const undo = () => {
    const last = history.at(-1);
    if (!last) return;
    setHistory(history.slice(0, -1));
    setQueue((current) => [
      last.card,
      ...current.filter(
        (card) =>
          !(last.outcome.type === "love" && card.id.startsWith(`${last.card.id}-variations`)),
      ),
    ]);
    setLearnt((count) => Math.max(0, count - 1));
    if (["keep", "love", "tie", "winner"].includes(last.outcome.type))
      setKept((count) => count - 1);
    setToast(undefined);
  };

  /** Puts the engine in a state on demand, so every state can be seen. */
  const preview = (next: "exploring" | "learning" | Status) => {
    setToast(undefined);
    if (next === "learning") {
      setLearnt(0);
      setQueue([]);
      setStatus("dreaming");
    } else if (next === "exploring") {
      setLearnt(Math.max(learnt, WARM_UP + 3));
      setStatus("dreaming");
    } else if (next === "quota") {
      setStatus("dreaming");
      setMade(limit);
    } else setStatus(next);
  };

  const phase =
    learnt < WARM_UP
      ? `Learning · ${learnt} of ${WARM_UP} verdicts`
      : `Exploring ${pick(THEMES, Math.floor(learnt / 4))}`;

  return {
    canUndo: history.length > 0,
    dismissToast: () => setToast(undefined),
    kept,
    learnt,
    limit,
    made,
    making,
    pause: () => setStatus("paused"),
    phase,
    preview,
    queue,
    raiseLimit: () => setLimit(made + 20),
    resume: () => setStatus("dreaming"),
    state,
    toast,
    undo,
    verdict,
  };
}

export type Dream = ReturnType<typeof useDream>;
