import { useShortcuts } from "../../lib/shortcuts";

type Keys = {
  accept: () => void;
  like: () => void;
  dislike: () => void;
  undo: () => void;
  pick: (i: number) => void;
  chrome: () => void;
  details: () => void;
};

/** The deck's keys while its page is showing; 1–4 pick takes here, in place of switching pages. */
export function DeckKeys(props: Keys) {
  useShortcuts("Deck", [
    { keys: "a", label: "Accept", run: () => props.accept() },
    { keys: "f", label: "Like", run: () => props.like() },
    { keys: "x", label: "Dislike", run: () => props.dislike() },
    { keys: "u", label: "Undo", run: () => props.undo() },
    { keys: "c", label: "Media Alone", run: () => props.chrome() },
    { keys: "d", label: "Details", run: () => props.details() },
    ...[1, 2, 3, 4].map((n) => ({
      keys: String(n),
      label: `Pick Take ${n}`,
      run: () => props.pick(n - 1),
    })),
  ]);
  return null;
}
