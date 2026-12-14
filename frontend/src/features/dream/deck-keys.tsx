import { untrack } from "solid-js";

import { RATING_KEYS, useShortcuts } from "../../lib/shortcuts";

type Keys = {
  accept: () => void;
  like: () => void;
  dislike: () => void;
  undo: () => void;
  upscale: () => void;
  /** Review: S skips in place of A accepting, and nothing to upscale. */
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
    { keys: RATING_KEYS.like, label: "Like", run: () => props.like() },
    { keys: RATING_KEYS.dislike, label: "Dislike", run: () => props.dislike() },
    { keys: RATING_KEYS.undo, label: "Undo", run: () => props.undo() },
    ...(review
      ? []
      : [{ keys: RATING_KEYS.upscale, label: "Upscale", run: () => props.upscale() }]),
    { keys: "c", label: "Media Alone", run: () => props.chrome() },
    { keys: RATING_KEYS.details, label: "Details", run: () => props.details() },
    { keys: "Escape", label: "Show Controls", run: () => props.back() },
  ]);
  return null;
}
