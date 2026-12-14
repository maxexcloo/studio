import type { JSX } from "@solidjs/web";
import { Check, Copy, Lock } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { copy } from "../../lib/clipboard";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";

/** A copy of a list sorted A–Z by the name each item shows. */
export const byName = <T,>(items: readonly T[] | null | undefined, name: (item: T) => string) =>
  [...(items ?? [])].sort((a, b) => name(a).localeCompare(name(b)));

/** A label on the left and its control on the right; at least 44px tall on phones. */
export const Row = (props: {
  label: JSX.Element;
  hint?: JSX.Element;
  children?: JSX.Element;
  class?: string;
  /** On phones, the control goes under the label, selects and segmented choices full width. */
  stack?: boolean;
}) => (
  <div
    class={[
      "flex min-h-13 items-center justify-between gap-4 py-2 md:min-h-12",
      { "max-md:flex-col max-md:items-stretch max-md:gap-2": props.stack },
      props.class,
    ]}
  >
    <div class="min-w-0">
      <div class="text-base md:text-sm">{props.label}</div>
      <Show when={props.hint}>
        <div class="text-xs text-muted">{props.hint}</div>
      </Show>
    </div>
    {/* Controls carry their own labels for screen readers; the row's label is the visible one. */}
    <div
      class={[
        "flex shrink-0 items-center gap-2 [&_.number-field>.label]:sr-only [&>.select]:w-56",
        {
          "max-md:w-full max-md:justify-between max-md:[&>.select]:flex-1 max-md:[&>[role=radiogroup]]:flex-1":
            props.stack,
        },
      ]}
    >
      {props.children}
    </div>
  </div>
);

/** A row's value set in studio.yaml: shown, never editable here. */
export const Locked = () => (
  <span class="inline-flex items-center gap-1 align-middle whitespace-nowrap">
    <Icon of={Lock} class="size-3" />
    Set in studio.yaml
  </span>
);

/** The first three, then Show More (N), so short sections stay scannable. */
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
      <Show when={!all() && props.items.length > limit()}>
        <button
          class="flex min-h-12 w-full items-center text-base text-muted hover:text-foreground md:min-h-10 md:text-sm"
          onClick={() => setAll(true)}
        >
          Show More ({props.items.length - limit()})
        </button>
      </Show>
    </>
  );
}

/** Copy, with a check in place for a moment as its only confirmation. */
export function CopyButton(props: { text: string; label?: string }) {
  const [done, setDone] = createSignal(false);
  const run = () => {
    void copy(props.text);
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <Show
      when={props.label}
      fallback={
        <Button size="sm" variant="ghost" label="Copy" onClick={run}>
          <Icon of={done() ? Check : Copy} />
        </Button>
      }
    >
      <Button size="sm" variant="secondary" onClick={run}>
        <Icon of={done() ? Check : Copy} />
        {done() ? "Copied" : props.label}
      </Button>
    </Show>
  );
}
