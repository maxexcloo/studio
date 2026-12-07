import type { RefObject } from "react";

import { useSurfaceKeys } from "../../ui/useSurfaceKeys";
import type { DeckCard } from "./deck";
import type { DeckView } from "./useDeckView";
import type { DeckVerdict } from "./verdicts";

/** D and F rate as the viewer does; the third answer's key is its initial, Accept or Skip. */
const keyVerdict = (key: string, card: DeckCard): DeckVerdict | undefined =>
  key === "d"
    ? "dislike"
    : key === "f"
      ? "like"
      : key === (card.kind === "library" ? "s" : "a")
        ? "keep"
        : undefined;

/**
 * The deck's keys: D, F and A or S judge, U undoes, C shows the media alone, ↑ Details; a set steps
 * members with the arrows, picks with 1–9 or Space and shows one side with Z. Escape
 * steps back from media alone, Details and one side at a time. Returns the shortcuts popover's id.
 */
export function useDeckKeys({
  top,
  root,
  deck,
  phone,
  undo,
  act,
}: {
  top: DeckCard | undefined;
  root: RefObject<HTMLDivElement | null>;
  deck: DeckView;
  phone: boolean;
  undo: () => void;
  act: (verdict: DeckVerdict) => Promise<void>;
}) {
  const { bare, details, side } = deck;
  function stepBack() {
    if (bare) deck.setBare(false);
    else if (details) deck.setDetails(false);
    else if (deck.view.solo && !phone) deck.update({ solo: false });
    else return false;
    return true;
  }
  function respond(event: KeyboardEvent) {
    const key = event.key.toLowerCase();
    const count = top?.members.length ?? 0;
    if (event.shiftKey) return;
    if (key === "u") return undo();
    if (key === "c") return deck.toggleBare();
    if (key === "arrowup") {
      event.preventDefault();
      return deck.setDetails(!details);
    }
    if (!top) return;
    const verdict = keyVerdict(key, top);
    if (verdict) {
      event.preventDefault();
      if (!event.repeat) void act(verdict);
    } else if (count > 1 && (key === "arrowleft" || key === "arrowright")) {
      event.preventDefault();
      deck.update({
        side: Math.max(0, Math.min(count - 1, side + (key === "arrowright" ? 1 : -1))),
        keyboard: true,
      });
    } else if (count > 1 && /^[1-9]$/.test(key) && Number(key) <= count)
      deck.togglePick(Number(key) - 1);
    else if (count > 1 && key === " ") {
      event.preventDefault();
      deck.togglePick(side);
    } else if (count > 1 && key === "z" && !phone) deck.update({ solo: !deck.view.solo });
  }
  return useSurfaceKeys(top ? root : null, {
    shortcuts:
      !phone && top && !bare ? { opened: deck.shortcuts, setOpened: deck.setShortcuts } : undefined,
    onSelectAll: deck.multi ? deck.pickAll : undefined,
    onEscape: (event) => {
      if (stepBack()) event.preventDefault();
    },
    onKey: respond,
  });
}
