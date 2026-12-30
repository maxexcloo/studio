import type { JSX } from "@solidjs/web";
import { type IconNode, LoaderCircle } from "lucide";
import { Show } from "solid-js";

import { Icon } from "./icon";

/**
 * An empty state's one short Title Case line, centred both ways; `compact` fits it into a popup or
 * list. Only a failure (Try Again) and Dream's empty deck (the other kind) take an `action`. A data
 * page with nothing yet gives its `icon` and a `hint` on what will fill it, as the page's one state.
 */
export const Empty = (props: {
  children?: JSX.Element;
  icon?: IconNode;
  hint?: string;
  action?: JSX.Element;
  class?: string;
  compact?: boolean;
}) => (
  <div
    class={[
      "flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-center text-sm text-muted",
      props.compact ? "px-4 py-4" : "px-6 py-8",
      props.class,
    ]}
  >
    <Show when={props.icon}>{(icon) => <Icon of={icon()} class="size-8" />}</Show>
    <p class={["max-w-sm text-balance", props.hint && "font-medium text-foreground"]}>
      {props.children}
    </p>
    <Show when={props.hint}>
      <p class="-mt-2 max-w-sm text-balance">{props.hint}</p>
    </Show>
    <Show when={props.action}>{props.action}</Show>
  </div>
);

/** A loading line with a spinner, centred both ways in the area it stands for as `Empty` is, fading in only once loading takes a moment; `compact` fits it into a popup or dock. */
export const LoadingState = (props: { label: string; compact?: boolean; class?: string }) => (
  <div
    role="status"
    class={[
      "flex animate-[fade_var(--duration-fast)_var(--ease-out)_150ms_backwards] items-center justify-center gap-2 text-sm text-muted motion-reduce:animate-none",
      props.compact ? "py-4" : "min-h-0 flex-1 py-16",
      props.class,
    ]}
  >
    <Spinner />
    {props.label}
  </div>
);

/** Lucide's loader, turning; slowly with motion reduced, as it shows progress rather than decorates. */
export const Spinner = (props: { class?: string }) => (
  <Icon of={LoaderCircle} class={["spinner-spin pointer-events-none shrink-0", props.class]} />
);

/** What dropping a file here does, over the region that takes it while a file is dragged over. */
export const DropHint = (props: { class?: string; children: JSX.Element }) => (
  <div
    class={[
      "pointer-events-none absolute z-(--layer-raised) grid place-items-center border-2 border-dashed border-foreground/40 bg-background/70 text-sm font-medium",
      props.class,
    ]}
  >
    {props.children}
  </div>
);
