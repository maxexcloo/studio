// The search box over a list, whose typing stays local until it rests.
import { createEffect, createSignal, onCleanup } from "solid-js";

import { choices, choose, type Scope } from "../../../app/gallery/gallery-state";

/** A list's search as it is typed: typing stays local, and the list follows a moment later. */
export function useTypedSearch(kind: () => Scope) {
  const saved = () => choices(kind()).q;
  const [text, setText] = createSignal(saved);
  let timer = 0;
  createEffect(saved, () => clearTimeout(timer));
  onCleanup(() => clearTimeout(timer));
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    const of = kind();
    timer = window.setTimeout(() => choose(of, { q: v }), 250);
  };
  return [text, type] as const;
}
