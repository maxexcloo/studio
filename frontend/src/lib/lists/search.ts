import { createSignal, onCleanup } from "solid-js";

/** Whether text holds every word of a search, in any order. */
export function matches(text: string, q: string) {
  const lower = text.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((word) => lower.includes(word));
}

/** A search's text as typed and, a moment after typing stops, trimmed for the query it runs. */
export function createSearch(start = "") {
  const [typed, setTyped] = createSignal(start);
  const [q, setQ] = createSignal(start);
  let timer = 0;
  onCleanup(() => clearTimeout(timer));
  const type = (v: string) => {
    setTyped(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => setQ(v.trim()), 250);
  };
  return [typed, q, type] as const;
}
