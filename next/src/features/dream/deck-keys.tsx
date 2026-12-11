import { untrack } from "solid-js";

import { useShortcuts } from "../../lib/shortcuts";

type Keys = {
  accept: () => void;
  like: () => void;
  dislike: () => void;
  undo: () => void;
  pick: (i: number) => void;
  chrome: () => void;
  details: () => void;
  pickAll: () => void;
  /** Review: S skips in place of A accepting. */
  review?: boolean;
};

/** The deck's keys while its page is showing; 1–4 pick takes here, in place of switching pages. */
export function DeckKeys(props: Keys) {
  const review = untrack(() => props.review);
  useShortcuts("Deck", [
    {
      keys: review ? "s" : "a",
      label: review ? "Skip" : "Accept",
      run: () => props.accept(),
    },
    { keys: "f", label: "Star", run: () => props.like() },
    { keys: "d", label: "Hide", run: () => props.dislike() },
    { keys: "u", label: "Undo", run: () => props.undo() },
    { keys: "c", label: "Media Alone", run: () => props.chrome() },
    { keys: "i", label: "Details", run: () => props.details() },
    { keys: "Mod+a", label: "Pick All or None", run: () => props.pickAll() },
    ...[1, 2, 3, 4].map((n) => ({
      keys: String(n),
      label: `Pick Take ${n}`,
      run: () => props.pick(n - 1),
    })),
  ]);
  return null;
}
