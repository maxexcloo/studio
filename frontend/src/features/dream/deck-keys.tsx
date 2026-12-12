import { untrack } from "solid-js";

import { useShortcuts } from "../../lib/shortcuts";

type Keys = {
  accept: () => void;
  like: () => void;
  dislike: () => void;
  undo: () => void;
  pick: (i: number) => void;
  pickShown: () => void;
  pickAll: () => void;
  step: (by: number) => void;
  /** Review: S skips in place of A accepting. */
  review?: boolean;
  /** Escape shows the chrome again after Media Alone. */
  back: () => void;
  chrome: () => void;
  details: () => void;
};

/** The deck's keys while its page is showing; 1–9 pick takes here, in place of switching pages. */
export function DeckKeys(props: Keys) {
  const review = untrack(() => props.review);
  useShortcuts("Deck", [
    {
      keys: review ? "s" : "a",
      label: review ? "Skip" : "Accept",
      run: () => props.accept(),
    },
    { keys: "f", label: "Like", run: () => props.like() },
    { keys: "x", label: "Dislike", run: () => props.dislike() },
    { keys: "u", label: "Undo", run: () => props.undo() },
    { keys: "c", label: "Media Alone", run: () => props.chrome() },
    { keys: "d or ArrowUp", label: "Details", run: () => props.details() },
    { keys: "Escape", label: "Show Controls", run: () => props.back() },
    { keys: "ArrowLeft", label: "Previous Take", run: () => props.step(-1) },
    { keys: "ArrowRight", label: "Next Take", run: () => props.step(1) },
    { keys: " ", label: "Pick Shown Take", run: () => props.pickShown() },
    { keys: "Mod+a", label: "Pick All or None", run: () => props.pickAll() },
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
      keys: String(n),
      label: `Pick Take ${n}`,
      run: () => props.pick(n - 1),
    })),
  ]);
  return null;
}
