// A simulated Dream engine: an append-only stream of cards, optimistic verdicts with undo, a
// daily quota and every non-ready state. No network.
import { useEffect, useState } from "react";

import {
  type Card,
  describe,
  keeps,
  makeCard,
  type Outcome,
  pick,
  THEMES,
  variationsOf,
} from "./cards";

export type Status = "dreaming" | "failed" | "offline" | "paused" | "quota";
export type Preview = "exploring" | "learning" | Status;
export type Toast = { id: number; text: string };

const MAKE_MS = 1800;
const TOAST_MS = 5000;
/** Verdicts before Dream starts exploring beyond what you keep. */
export const WARM_UP = 5;

type DreamOptions = {
  /** Unrated cards Dream keeps ready after the current position before it pauses making. */
  buffer: number;
  /** Starts from your own piece on this idea instead of Dream's first picks. */
  idea?: string;
};

export function useDream({ buffer, idea: initialIdea = "" }: DreamOptions) {
  const [idea, setIdea] = useState(initialIdea);
  const [stream, setStream] = useState<Card[]>(() =>
    initialIdea
      ? [{ ...makeCard(0, initialIdea), reason: "You made this" }]
      : [0, 1, 2].map((n) => makeCard(n)),
  );
  /** The card being looked at, for surfaces that step through the stream; -1 otherwise. */
  const [index, setIndex] = useState(initialIdea ? 0 : -1);
  const [verdicts, setVerdicts] = useState<Record<string, Outcome>>({});
  /** Cards with a verdict, newest first. */
  const [history, setHistory] = useState<Card[]>([]);
  const [made, setMade] = useState(stream.length);
  const [limit, setLimit] = useState(40);
  const [status, setStatus] = useState<Status>("dreaming");
  const [learnt, setLearnt] = useState(0);
  const [toast, setToast] = useState<Toast>();

  const state: Status = status === "dreaming" && made >= limit ? "quota" : status;
  const ahead = stream.slice(index + 1).filter((card) => !verdicts[card.id]).length;
  const making = state === "dreaming" && ahead < buffer;

  // Dream appends one card at a time at the end; each arrival schedules the next.
  useEffect(() => {
    if (!making) return;
    const timer = window.setTimeout(() => {
      setStream((current) => [...current, makeCard(made, idea)]);
      setMade(made + 1);
    }, MAKE_MS);
    return () => window.clearTimeout(timer);
  }, [making, made, idea]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  /** What verdicts put in the Library, newest first. */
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
    setToast({ id: Date.now(), text: describe(outcome) });
    if (outcome.type === "love") {
      setStream((current) => {
        const at = current.indexOf(card);
        return [...current.slice(0, at + 1), variationsOf(card), ...current.slice(at + 1)];
      });
    }
  };

  /** Undoes a card's verdict, the latest by default, and any variations it queued. */
  const undo = (card = history[0]) => {
    if (!card) return;
    const variations = variationsOf(card).id;
    setHistory((current) => current.filter((candidate) => candidate !== card));
    setVerdicts(({ [card.id]: _, ...rest }) => rest);
    setStream((current) =>
      current.filter((candidate) => candidate.id !== variations || verdicts[variations]),
    );
    setLearnt((count) => Math.max(0, count - 1));
    setToast(undefined);
  };

  /** A new prompt re-centres Dream: your piece comes next and Dream continues around it. */
  const create = (prompt: string) => {
    const base = makeCard(made, prompt);
    const card: Card = {
      ...base,
      kind: "single",
      reason: "You made this",
      variants: base.variants.slice(0, 1),
    };
    setIdea(prompt);
    setStream((current) => [...current.slice(0, index + 1), card]);
    setMade(made + 1);
    setIndex(index + 1);
  };

  /** Puts the engine in a state on demand, so every state can be seen; learning is a first run. */
  const preview = (next: Preview) => {
    setToast(undefined);
    if (next === "learning") {
      setLearnt(0);
      setStream([]);
      setVerdicts({});
      setHistory([]);
      setIndex(-1);
    }
    if (next === "exploring") setLearnt(Math.max(learnt, WARM_UP + 3));
    if (next === "quota") setMade(limit);
    setStatus(["exploring", "learning", "quota"].includes(next) ? "dreaming" : (next as Status));
  };

  const phase =
    learnt < WARM_UP
      ? `Learning · ${learnt} of ${WARM_UP} verdicts`
      : `Exploring ${pick(THEMES, Math.floor(learnt / 4))}`;

  return {
    ahead,
    canUndo: history.length > 0,
    create,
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
    undo,
    verdict,
    verdicts,
  };
}

export type Dream = ReturnType<typeof useDream>;
