import type { JSX } from "@solidjs/web";
import { LoaderCircle } from "lucide";
import { Show } from "solid-js";

import { Icon } from "./icon";

/**
 * An empty state's one short Title Case line, centred both ways; `compact` fits it into a popup or
 * list. Only a failure takes an `action` (Try Again), and only Dream's deck a `title` over its line.
 */
export const Empty = (props: {
  children?: JSX.Element;
  title?: string;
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
    <p class="max-w-sm text-balance">
      <Show when={props.title}>
        <span class="mb-1 block text-base font-medium text-foreground">{props.title}</span>
      </Show>
      {props.children}
    </p>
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
