import { untrack } from "solid-js";

import { SHORTCUTS } from "../../lib/keys/shortcut-keys";
import { useShortcuts } from "../../lib/keys/shortcuts";

export type Keys = {
  accept: () => void;
  like: () => void;
  dislike: () => void;
  undo: () => void;
  /** Whether the shown card can upscale. */
  canUpscale?: () => boolean;
  upscale?: () => void;
  /** Review: S skips in place of A accepting, and D dislikes rather than passing. */
  review?: boolean;
  /** A storyboard's stills: A approves and D makes another. */
  approval?: boolean;
  /** Escape shows the chrome again after Full Screen. */
  back: () => void;
  chrome: () => void;
  /** Left out where cards have no details to show. */
  details?: () => void;
  /** Shows a comparison's side before (-1) or after (1) the one shown. */
  side?: (by: number) => void;
  /** Whether the shown card can zoom. */
  canZoom?: () => boolean;
  zoom?: () => void;
};

/** The deck's keys while its page is showing. */
export function DeckKeys(props: Keys) {
  const { approval, review, details } = untrack(() => ({
    approval: props.approval,
    review: props.review,
    details: props.details,
  }));
  const k = SHORTCUTS.Deck;
  useShortcuts("Deck", () => [
    { ...(review ? k.skip : approval ? k.approve : k.accept), run: () => props.accept() },
    { ...k.like, run: () => props.like() },
    {
      ...(approval ? k.redo : k.dislike),
      ...(review && { label: "Dislike" }),
      run: () => props.dislike(),
    },
    { ...k.undo, run: () => props.undo() },
    ...(props.canUpscale?.() ? [{ ...k.upscale, run: () => props.upscale?.() }] : []),
    { ...k.alone, run: () => props.chrome() },
    ...(details ? [{ ...k.details, run: () => props.details?.() }] : []),
    // Only Dream deals comparisons.
    ...(review || !props.side
      ? []
      : [
          { ...k.previous, run: () => props.side?.(-1) },
          { ...k.next, run: () => props.side?.(1) },
        ]),
    ...(props.canZoom?.() && props.zoom ? [{ ...k.zoom, run: () => props.zoom?.() }] : []),
    { ...k.back, run: () => props.back() },
  ]);
  return null;
}
