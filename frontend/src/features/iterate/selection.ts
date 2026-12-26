import { createSignal } from "solid-js";

/** The trails ticked in the list, by ref. */
export const [selecting, setSelecting] = createSignal(false, { ownedWrite: true });
export const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set<string>(), {
  ownedWrite: true,
});

export function exitSelecting() {
  setSelecting(false);
  setSelected(new Set<string>());
}
export function toggleSelected(ref: string) {
  const next = new Set(selected());
  if (!next.delete(ref)) next.add(ref);
  setSelected(next);
}
