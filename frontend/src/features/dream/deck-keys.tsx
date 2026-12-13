import { untrack } from "solid-js";

import { useShortcuts } from "../../lib/shortcuts";

type Keys = {
  accept: () => void;
  like: () => void;
  dislike: () => void;
  undo: () => void;
  /** Review: S skips in place of A accepting. */
  review?: boolean;
  /** Escape shows the chrome again after Media Alone. */
  back: () => void;
  chrome: () => void;
  details: () => void;
};

/** The deck's keys while its page is showing. */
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
  ]);
  return null;
}
