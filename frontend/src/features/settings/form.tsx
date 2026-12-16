import type { JSX } from "@solidjs/web";
import { Lock } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { Icon } from "../../ui/icon";

/** A copy of a list sorted A–Z by the name each item shows. */
export const byName = <T,>(items: readonly T[] | null | undefined, name: (item: T) => string) =>
  [...(items ?? [])].sort((a, b) => name(a).localeCompare(name(b)));

/** A row's value set in studio.yaml: shown, never editable here. */
export const Locked = () => (
  <span class="inline-flex items-center gap-1 align-middle whitespace-nowrap">
    <Icon of={Lock} class="size-3" />
    Set in studio.yaml
  </span>
);

/** The first three, then Show More (N), so short sections stay scannable; Show Less folds them again. */
export function Preview<T>(props: {
  items: T[];
  children: (item: T) => JSX.Element;
  fallback?: JSX.Element;
  limit?: number;
}) {
  const [all, setAll] = createSignal(false);
  const limit = () => props.limit ?? 3;
  return (
    <>
      <For each={all() ? props.items : props.items.slice(0, limit())} fallback={props.fallback}>
        {(item) => props.children(item)}
      </For>
      <Show when={props.items.length > limit()}>
        <button
          class="flex min-h-12 w-full items-center text-base text-muted hover:text-foreground md:min-h-10 md:text-sm"
          aria-expanded={all() ? "true" : "false"}
          onClick={() => setAll(!all())}
        >
          {all() ? "Show Less" : `Show More (${props.items.length - limit()})`}
        </button>
      </Show>
    </>
  );
}
