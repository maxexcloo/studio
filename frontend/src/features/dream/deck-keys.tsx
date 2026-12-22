import { untrack } from "solid-js";

import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";

type Keys = {
  accept: () => void;
  like: () => void;
  dislike: () => void;
  undo: () => void;
  /** Left out where there is nothing to upscale with. */
  upscale?: () => void;
  /** Review: S skips in place of A accepting, and D dislikes rather than passing. */
  review?: boolean;
  /** Escape shows the chrome again after Full Screen. */
  back: () => void;
  chrome: () => void;
  /** Left out where cards have no details to show. */
  details?: () => void;
  /** Shows a comparison's side before (-1) or after (1) the one shown. */
  side: (by: number) => void;
  zoom: () => void;
};

/** The deck's keys while its page is showing. */
export function DeckKeys(props: Keys) {
  const { review, upscale, details } = untrack(() => ({
    review: props.review,
    upscale: props.upscale,
    details: props.details,
  }));
  const k = SHORTCUTS.Deck;
  useShortcuts("Deck", [
    { ...(review ? k.skip : k.accept), run: () => props.accept() },
    { ...k.like, run: () => props.like() },
    { ...k.dislike, ...(review && { label: "Dislike" }), run: () => props.dislike() },
    { ...k.undo, run: () => props.undo() },
    ...(upscale ? [{ ...k.upscale, run: () => props.upscale?.() }] : []),
    { ...k.alone, run: () => props.chrome() },
    ...(details ? [{ ...k.details, run: () => props.details?.() }] : []),
    // Only Dream deals comparisons.
    ...(review
      ? []
      : [
          { ...k.previous, run: () => props.side(-1) },
          { ...k.next, run: () => props.side(1) },
        ]),
    { ...k.zoom, run: () => props.zoom() },
    { ...k.back, run: () => props.back() },
  ]);
  return null;
}
