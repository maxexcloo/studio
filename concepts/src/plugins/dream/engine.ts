// A simulated Dream engine: an append-only stream of cards, optimistic verdicts with undo, a
// daily quota and every non-ready state. No network.
import { useEffect, useState } from "react";

import {
  type Card,
  keptItems,
  makeCard,
  type Outcome,
  pick,
  THEMES,
  variationsId,
  variationsOf,
} from "./cards";

export type Status = "dreaming" | "failed" | "offline" | "paused" | "quota";
export type Preview = "exploring" | "learning" | Status;

const MAKE_MS = 1800;
/** Verdicts before Dream starts exploring beyond what you keep. */
export const WARM_UP = 5;

type DreamOptions = {
  /** Unrated cards Dream keeps ready from the current position on before it pauses making. */
  buffer: number;
  /** Starts from your own piece on this idea instead of Dream's first picks. */
  idea?: string;
};

/** Pieces in a list of cards: every variant is one made piece. */
const pieces = (cards: Card[]) => cards.reduce((sum, card) => sum + card.variants.length, 0);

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
  /** Numbers the next card Dream makes. */
  const [serial, setSerial] = useState(stream.length);
  /** Pieces made today, each counted once as it is made. */
  const [made, setMade] = useState(() => pieces(stream));
  const [limit, setLimit] = useState(40);
  const [status, setStatus] = useState<Status>("dreaming");
  const [learnt, setLearnt] = useState(0);

  const state: Status = status === "dreaming" && made >= limit ? "quota" : status;
  const ahead = stream.slice(Math.max(index, 0)).filter((card) => !verdicts[card.id]).length;
  const making = state === "dreaming" && ahead < buffer;

  // Dream appends one card at a time at the end; each arrival schedules the next.
  useEffect(() => {
    if (!making) return;
    const timer = window.setTimeout(() => {
      const card = makeCard(serial, idea);
      setStream((current) => [...current, card]);
      setSerial(serial + 1);
      setMade((count) => count + card.variants.length);
    }, MAKE_MS);
    return () => window.clearTimeout(timer);
  }, [making, serial, idea]);

  /** What verdicts put in the Library, newest first. */
  const kept = history.flatMap((card) => {
    const outcome = verdicts[card.id];
    return outcome ? keptItems(card, outcome) : [];
  });

  /**
   * Records a verdict and returns the position of the next unrated card (variations of a loved
   * one come first), or the end of the stream; a stepping surface moves there.
   */
  const verdict = (card: Card, outcome: Outcome) => {
    const at = stream.indexOf(card);
    const later = stream.slice(at + 1).findIndex((candidate) => !verdicts[candidate.id]);
    const next = outcome.type === "love" ? at + 1 : later === -1 ? stream.length : at + 1 + later;
    setVerdicts((current) => ({ ...current, [card.id]: outcome }));
    setHistory((current) => [card, ...current.filter((candidate) => candidate !== card)]);
    setLearnt((count) => count + 1);
    if (outcome.type === "love") {
      const variations = variationsOf(card, outcome.loved);
      setStream((current) => {
        const position = current.indexOf(card);
        return [...current.slice(0, position + 1), variations, ...current.slice(position + 1)];
      });
      setMade((count) => count + variations.variants.length);
    }
    if (index >= 0) setIndex(next);
    return next;
  };

  /** Undoes a card's verdict, the latest by default, and any variations it queued unrated. */
  const undo = (card = history[0]) => {
    if (!card) return;
    const variations = stream.find(
      (candidate) => candidate.id === variationsId(card) && !verdicts[candidate.id],
    );
    setHistory((current) => current.filter((candidate) => candidate !== card));
    setVerdicts(({ [card.id]: _, ...rest }) => rest);
    setLearnt((count) => Math.max(0, count - 1));
    if (variations) {
      setStream((current) => current.filter((candidate) => candidate !== variations));
      setMade((count) => count - variations.variants.length);
    }
  };

  /**
   * A new prompt re-centres Dream: your piece comes next and Dream continues around it. Returns
   * its position.
   */
  const create = (prompt: string) => {
    const base = makeCard(serial, prompt);
    const card: Card = {
      ...base,
      kind: "single",
      reason: "You made this",
      variants: base.variants.slice(0, 1),
    };
    const at = Math.min(index + 1, stream.length);
    setIdea(prompt);
    setStream((current) => [...current.slice(0, at), card]);
    setSerial(serial + 1);
    setMade((count) => count + 1);
    setIndex(at);
    return at;
  };

  /** Puts the engine in a state on demand, so every state can be seen; learning is a first run. */
  const preview = (next: Preview) => {
    if (next === "learning") {
      setLearnt(0);
      setStream([]);
      setVerdicts({});
      setHistory([]);
      setIndex((current) => Math.min(current, 0));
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
    undo,
    verdict,
    verdicts,
  };
}

export type Dream = ReturnType<typeof useDream>;
