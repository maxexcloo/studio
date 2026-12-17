import { Dynamic } from "@solidjs/web";
import type Katex from "katex";
import { createEffect, createSignal } from "solid-js";

// Loaded once, on the first formula; every formula renders once it has.
const [katex, setKatex] = createSignal<typeof Katex>();
let loading: Promise<void> | undefined;
const load = () =>
  (loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([m]) => void setKatex(() => m.default),
  ));

/** A formula, shown as its TeX until KaTeX has loaded; a displayed one scrolls sideways when wide. */
export function Maths(props: { text: string; display?: boolean }) {
  void load();
  let el!: HTMLElement;
  createEffect(
    () => [katex(), props.text, !!props.display] as const,
    ([k, text, display]) => {
      if (k) k.render(text, el, { displayMode: display, throwOnError: false });
      else el.textContent = text;
    },
  );
  return (
    <Dynamic
      component={props.display ? "div" : "span"}
      ref={(e: HTMLElement) => (el = e)}
      class={props.display ? "overflow-x-auto overflow-y-hidden" : undefined}
    />
  );
}
