import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, For, onSettled, Show } from "solid-js";

import { Button } from "./button";

/**
 * Tags as wrapping chips: a list longer than two rows shows those two and `Show All (N)`, which
 * shows the rest until `Show Less`. The rows are measured, so it holds at any width.
 */
export function TagList<T>(props: {
  items: T[];
  children: (item: T) => JSX.Element;
  /** The chips' gaps. */
  class?: string;
  /** What the tags are of, such as an item's ID: another one's start folded. */
  of?: unknown;
}) {
  const [all, setAll] = createSignal(false);
  /** The height of the first two rows, while there are more. */
  const [fold, setFold] = createSignal<number>();
  let list!: HTMLDivElement;
  const folded = () => !all() && fold() !== undefined;
  const measure = () => {
    const chips = [...list.children] as HTMLElement[];
    const tops = [...new Set(chips.map((c) => c.offsetTop))].sort((a, b) => a - b);
    const kept = chips.filter((c) => c.offsetTop <= (tops[1] ?? 0));
    const last = kept.at(-1);
    setFold(tops.length > 2 && last ? last.offsetTop - tops[0]! + last.offsetHeight : undefined);
    // What is folded away takes no focus.
    for (const c of chips) c.inert = !all() && tops.length > 2 && !kept.includes(c);
  };
  onSettled(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  });
  createEffect(
    () => props.of,
    () => void setAll(false),
  );
  // A list that changes without changing height is measured again.
  createEffect(
    () => props.items,
    () => measure(),
  );
  return (
    <div>
      <div
        ref={list}
        class={`flex flex-wrap ${props.class ?? "gap-2"} ${folded() ? "overflow-hidden" : ""}`}
        style={{ "max-height": folded() ? `${fold()}px` : undefined }}
      >
        <For each={props.items}>{(item) => props.children(item)}</For>
      </div>
      <Show when={fold()}>
        <Button
          variant="ghost"
          size="sm"
          class="mt-1 -ml-3 text-muted"
          aria-expanded={all() ? "true" : "false"}
          onClick={() => {
            setAll(!all());
            measure();
          }}
        >
          {all() ? "Show Less" : `Show All (${props.items.length})`}
        </Button>
      </Show>
    </div>
  );
}
