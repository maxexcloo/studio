// A simulated Dream auto mode for Imagine: while on, Studio keeps adding pieces around the
// current idea after the one you are looking at. Verdicts are optimistic and undoable; there is
// a daily quota and every non-ready state. No network.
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
/** Pieces Dream keeps ready ahead of the one you are looking at. */
const BUFFER = 2;
const MAKE_MS = 1800;
const TOAST_MS = 5000;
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
  const [idea, setIdea] = useState("Amber Dune at first light");
  const [stream, setStream] = useState<Card[]>(() => [
    { ...makeCard(0, "Amber Dune at first light"), reason: "You made this" },
  ]);
  const [index, setIndex] = useState(0);
  const [verdicts, setVerdicts] = useState<Record<string, Outcome>>({});
  const [history, setHistory] = useState<Card[]>([]);
  const [made, setMade] = useState(1);
  const [limit, setLimit] = useState(40);
  const [status, setStatus] = useState<Status>("dreaming");
  const [learnt, setLearnt] = useState(0);
  const [toast, setToast] = useState<Toast>();

  const state: Status = status === "dreaming" && made >= limit ? "quota" : status;
  const ahead = stream.length - index - 1;
  const making = state === "dreaming" && ahead < BUFFER;

  // While on, Dream adds one piece at a time after the current one; each arrival schedules the next.
  useEffect(() => {
    if (!making) return;
    const timer = window.setTimeout(() => {
      setStream((current) => [...current, makeCard(made + 1, idea)]);
      setMade(made + 1);
    }, MAKE_MS);
    return () => window.clearTimeout(timer);
  }, [making, made, idea]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const kept = Object.values(verdicts).filter((outcome) =>
    ["keep", "love", "tie", "winner"].includes(outcome.type),
  ).length;

  const verdict = (card: Card, outcome: Outcome) => {
    setVerdicts((current) => ({ ...current, [card.id]: outcome }));
    setHistory((current) => [...current, card]);
    setLearnt((count) => count + 1);
    setToast({ id: Date.now(), text: describe(outcome) });
    if (outcome.type === "love") {
      setStream((current) => {
        const at = current.findIndex((candidate) => candidate.id === card.id);
        return [...current.slice(0, at + 1), variationsOf(card), ...current.slice(at + 1)];
      });
    }
  };

  const undo = () => {
    const last = history.at(-1);
    if (!last) return;
    setHistory(history.slice(0, -1));
    setVerdicts(({ [last.id]: _, ...rest }) => rest);
    setStream((current) => current.filter((card) => !card.id.startsWith(`${last.id}-variations`)));
    setLearnt((count) => Math.max(0, count - 1));
    setToast(undefined);
  };

  /** A new prompt re-centres Dream: your piece comes next and Dream continues around it. */
  const create = (prompt: string) => {
    const card = {
      ...makeCard(made + 1, prompt),
      kind: "single" as const,
      reason: "You made this",
    };
    card.variants = card.variants.slice(0, 1);
    setIdea(prompt);
    setStream((current) => [...current.slice(0, index + 1), card]);
    setMade(made + 1);
    setIndex(index + 1);
  };

  /** Puts the engine in a state on demand, so every state can be seen. */
  const preview = (next: "exploring" | "learning" | Status) => {
    setToast(undefined);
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
    idea,
    index,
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
    setIndex,
    state,
    stream,
    toast,
    create,
    undo,
    verdict,
    verdicts,
  };
}

export type Dream = ReturnType<typeof useDream>;
