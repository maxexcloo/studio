import type { JSX } from "@solidjs/web";
import { Check, Copy, Lock } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { copy } from "../../lib/clipboard";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";

/** A titled card of rows, all on one left edge. */
export const Group = (props: {
  title?: string;
  hint?: JSX.Element;
  action?: JSX.Element;
  children: JSX.Element;
}) => (
  <section class="space-y-2">
    <Show when={props.title || props.action}>
      <div class="flex min-h-8 items-end justify-between gap-3 px-1">
        <h3 class="text-xs text-muted">{props.title}</h3>
        {props.action}
      </div>
    </Show>
    <div class="divide-y divide-separator rounded-lg bg-surface px-4">{props.children}</div>
    <Show when={props.hint}>
      <p class="px-1 text-xs text-muted">{props.hint}</p>
    </Show>
  </section>
);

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
        "flex shrink-0 items-center gap-2 [&_.number-field>.label]:sr-only",
        {
          "max-md:w-full max-md:justify-between max-md:[&>.select]:flex-1 max-md:[&>.tabs__list-container]:flex-1":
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
  <span class="flex items-center gap-1 text-xs text-muted">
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
        <Icon of={done() ? Check : Copy} class="size-4" />
        {done() ? "Copied" : props.label}
      </Button>
    </Show>
  );
}
