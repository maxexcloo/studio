import { useShortcuts } from "../../lib/shortcuts";

type Keys = {
  accept: () => void;
  star: () => void;
  hide: () => void;
  undo: () => void;
  pick: (i: number) => void;
  all: () => void;
  chrome: () => void;
  details: () => void;
};

/** Dream's keys while the deck is on screen; 1–4 pick takes here, in place of switching pages. */
export function DeckKeys(props: Keys) {
  useShortcuts("Dream", [
    { keys: "a", label: "Accept", run: () => props.accept() },
    { keys: "f", label: "Star", run: () => props.star() },
    { keys: "d", label: "Hide", run: () => props.hide() },
    { keys: "u", label: "Undo", run: () => props.undo() },
    { keys: "Mod+a", label: "Select All or None", run: () => props.all() },
    { keys: "c", label: "Media Alone", run: () => props.chrome() },
    { keys: "i", label: "Details", run: () => props.details() },
    ...[1, 2, 3, 4].map((n) => ({
      keys: String(n),
      label: `Pick Take ${n}`,
      run: () => props.pick(n - 1),
    })),
  ]);
  return null;
}
