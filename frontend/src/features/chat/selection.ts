import { createSignal } from "solid-js";

/** The conversations ticked in the list. */
export const [selecting, setSelecting] = createSignal(false, { ownedWrite: true });
export const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set<string>(), {
  ownedWrite: true,
});

export function exitSelecting() {
  setSelecting(false);
  setSelected(new Set<string>());
}
export function toggleSelected(id: string) {
  const next = new Set(selected());
  if (!next.delete(id)) next.add(id);
  setSelected(next);
}
