import { createSignal, onCleanup } from "solid-js";

/** A search's text as typed and, a moment after typing stops, trimmed for the query it runs. */
export function createSearch() {
  const [typed, setTyped] = createSignal("");
  const [q, setQ] = createSignal("");
  let timer = 0;
  onCleanup(() => clearTimeout(timer));
  const type = (v: string) => {
    setTyped(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => setQ(v.trim()), 250);
  };
  return [typed, q, type] as const;
}
