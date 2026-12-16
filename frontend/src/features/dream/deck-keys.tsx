import { untrack } from "solid-js";

import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";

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
  const k = SHORTCUTS.Deck;
  useShortcuts("Deck", [
    { ...(review ? k.skip : k.accept), run: () => props.accept() },
    { ...k.like, run: () => props.like() },
    { ...k.dislike, run: () => props.dislike() },
    { ...k.undo, run: () => props.undo() },
    ...(review ? [] : [{ ...k.upscale, run: () => props.upscale() }]),
    { ...k.alone, run: () => props.chrome() },
    { ...k.details, run: () => props.details() },
    { ...k.back, run: () => props.back() },
  ]);
  return null;
}
