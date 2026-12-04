// A simulated For You feed: Dream appends new pieces at the end while fewer than a few are
// unrated. Verdicts are optimistic and undoable per piece; there is a daily quota and every
// non-ready state. No network.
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

const MODELS = ["Radiance XL", "Radiance Turbo", "Flux Dev", "Wan Video"];
const THEMES = ["warmer light", "cooler palettes", "wide landscapes", "close textures", "night"];
/** Unrated pieces Dream keeps ready at the end of the feed. */
const BUFFER = 3;
const MAKE_MS = 1800;
/** Verdicts before Dream starts exploring beyond what you keep. */
export const WARM_UP = 5;

const pick = <T>(list: T[], index: number) => list[index % list.length] as T;

function makeCard(n: number, idea: string): Card {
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
  return {
    id: `dream-${n}`,
    idea: idea || `${lead}, ${pick(THEMES, n + 1)}`,
    kind,
    reason,
    variants,
  };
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
  const [stream, setStream] = useState<Card[]>(() => [1, 2, 3].map((n) => makeCard(n, "")));
  const [verdicts, setVerdicts] = useState<Record<string, Outcome>>({});
  const [history, setHistory] = useState<Card[]>([]);
  const [made, setMade] = useState(3);
  const [limit, setLimit] = useState(40);
  const [status, setStatus] = useState<Status>("dreaming");
  const [learnt, setLearnt] = useState(0);

  const state: Status = status === "dreaming" && made >= limit ? "quota" : status;
  const ahead = stream.filter((card) => !verdicts[card.id]).length;
  const making = state === "dreaming" && ahead < BUFFER;

  // Dream appends one piece at a time at the end, so nothing above ever moves.
  useEffect(() => {
    if (!making) return;
    const timer = window.setTimeout(() => {
      setStream((current) => [...current, makeCard(made + 1, "")]);
      setMade(made + 1);
    }, MAKE_MS);
    return () => window.clearTimeout(timer);
  }, [making, made]);

  const keeps = (outcome: Outcome) => ["keep", "love", "tie", "winner"].includes(outcome.type);
  /** What a verdict put in the Library, newest first. */
  const kept = history.flatMap((card) => {
    const outcome = verdicts[card.id];
    if (!outcome || !keeps(outcome)) return [];
    if (outcome.type === "winner") return [outcome.winner.item];
    return card.variants.map((variant) => variant.item);
  });

  const verdict = (card: Card, outcome: Outcome) => {
    setVerdicts((current) => ({ ...current, [card.id]: outcome }));
    setHistory((current) => [card, ...current.filter((candidate) => candidate !== card)]);
    setLearnt((count) => count + 1);
    if (outcome.type === "love") {
      setStream((current) => {
        const at = current.indexOf(card);
        return [...current.slice(0, at + 1), variationsOf(card), ...current.slice(at + 1)];
      });
    }
  };

  const undo = (card = history[0]) => {
    if (!card) return;
    setHistory((current) => current.filter((candidate) => candidate !== card));
    setVerdicts(({ [card.id]: _, ...rest }) => rest);
    setStream((current) =>
      current.filter(
        (candidate) =>
          !candidate.id.startsWith(`${card.id}-variations`) || verdicts[candidate.id] !== undefined,
      ),
    );
    setLearnt((count) => Math.max(0, count - 1));
  };

  /** Puts the engine in a state on demand, so every state can be seen. */
  const preview = (next: "exploring" | "learning" | Status) => {
    if (next === "learning") {
      setLearnt(0);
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
    ahead,
    canUndo: history.length > 0,
    kept,
    learnt,
    limit,
    made,
    making,
    pause: () => setStatus("paused"),
    phase,
    preview,
    raiseLimit: () => setLimit(made + 20),
    resume: () => setStatus("dreaming"),
    state,
    stream,
    undo,
    verdict,
    verdicts,
  };
}

export type Dream = ReturnType<typeof useDream>;
