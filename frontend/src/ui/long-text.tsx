import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, onSettled, Show } from "solid-js";

import { ShowMore } from "./group";

/**
 * Long words in details (a prompt, a description, notes): five lines of them, then `Show More`. It
 * is measured, so it holds at any width and leaves short ones alone.
 */
export function LongText(props: {
  children: JSX.Element;
  class?: string;
  /** What the words are of, such as an item's ID: another one's start folded. */
  of?: unknown;
}) {
  const [all, setAll] = createSignal(false);
  const [long, setLong] = createSignal(false);
  let el!: HTMLDivElement;
  let words!: HTMLDivElement;
  onSettled(() => {
    // Six lines or more: a fold that hides less than a line and a half isn't worth its button.
    const measure = () =>
      setLong(words.offsetHeight > parseFloat(getComputedStyle(el).lineHeight) * 6.5);
    const observer = new ResizeObserver(measure);
    observer.observe(words);
    return () => observer.disconnect();
  });
  createEffect(
    () => props.of,
    () => void setAll(false),
  );
  const folded = () => long() && !all();
  return (
    <div class="min-w-0 flex-1">
      <div
        ref={el}
        class={[
          "text-sm leading-relaxed wrap-break-word",
          { "max-h-[5lh] overflow-hidden mask-b-from-60%": folded() },
          props.class,
        ]}
      >
        <div ref={words}>{props.children}</div>
      </div>
      <Show when={long()}>
        <ShowMore expanded={all()} onToggle={() => setAll(!all())} />
      </Show>
    </div>
  );
}
