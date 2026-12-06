import { useFocusTrap, useMergedRef } from "@mantine/hooks";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import { useVersionPending } from "../gallery/versionPending";
import { isMulti } from "./cards";
import type { DeckCard } from "./deck";
import { type CardView, restingView } from "./DreamCard";
import type { CardState } from "./verdicts";

/**
 * How the top card shows: the side shown, the picks and side Likes, one side at a time, the
 * media alone and Details. A new card opens on its first side with nothing picked.
 */
export function useDeckView(
  top: DeckCard | undefined,
  root: RefObject<HTMLDivElement | null>,
  busy: RefObject<boolean>,
) {
  const [view, setView] = useState<CardView & { key: string }>();
  const [bare, setBare] = useState(false);
  const [details, setDetails] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const previousFocus = useRef<HTMLElement | null>(null);
  const bareTrap = useFocusTrap(bare);
  const ref = useMergedRef(root, bareTrap);
  useLayoutEffect(() => {
    if (bare || !previousFocus.current) return;
    previousFocus.current.focus({ preventScroll: true });
    previousFocus.current = null;
  }, [bare]);
  const cardView: CardView =
    top && view?.key === top.key ? { ...view, bare } : { ...restingView, bare };
  const count = top?.members.length ?? 0;
  const side = Math.min(cardView.side, Math.max(0, count - 1));
  const { picked, liked } = cardView;
  const multi = Boolean(top && isMulti(top));
  // A two-way comparison keeps one pick, so only sets and three-way comparisons pick every side.
  const canPickAll = multi && count > 2;
  const update = (change: Partial<CardView>) => {
    if (top) setView({ ...cardView, side, ...change, key: top.key });
  };
  return {
    ref,
    view: { ...cardView, side },
    side,
    picked,
    liked,
    multi,
    canPickAll,
    bare,
    details,
    /** A new version of the shown result is being made, so its verdicts wait. */
    held: useVersionPending(top?.members[side]?.media.id),
    setDetails,
    shortcuts,
    setShortcuts,
    update,
    setSide: (next: number) => update({ side: Math.max(0, Math.min(count - 1, next)) }),
    togglePick(index: number) {
      if (!multi || busy.current) return;
      const has = picked.includes(index);
      // A two-way comparison keeps one pick; picking the other side moves it.
      const next = has
        ? picked.filter((entry) => entry !== index)
        : count === 2
          ? [index]
          : [...picked, index];
      update({ picked: next });
    },
    /** Picks every side, or none once all are picked. */
    pickAll() {
      if (!canPickAll || busy.current) return;
      update({ picked: picked.length === count ? [] : top!.members.map((_, index) => index) });
    },
    /** Likes a side on its own, keeping the card until its verdict; again takes the Like back. */
    toggleLike(index: number) {
      if (!multi || busy.current) return;
      update({
        liked: liked.includes(index) ? liked.filter((entry) => entry !== index) : [...liked, index],
      });
    },
    toggleBare() {
      // Hiding the chrome removes any focused control in it; the view keeps the shortcuts working.
      if (!bare) {
        previousFocus.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        root.current?.focus({ preventScroll: true });
      }
      setBare(!bare);
    },
    setBare,
    /** Shows a card again as it stood when judged. */
    restore(card: DeckCard, state: CardState) {
      setView({ ...restingView, ...state, key: card.key });
    },
  };
}
export type DeckView = ReturnType<typeof useDeckView>;
