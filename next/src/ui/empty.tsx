import type { JSX } from "@solidjs/web";
import { LoaderCircle } from "lucide";
import { Show } from "solid-js";

import { Icon } from "./icon";

/** One short subdued line, and at most the action that fills the view. */
export const Empty = (props: { children: JSX.Element; action?: JSX.Element; class?: string }) => (
  <div
    class={[
      "flex flex-col items-center gap-3 px-6 py-16 text-center text-sm text-muted",
      props.class,
    ]}
  >
    <p class="max-w-xs text-balance">{props.children}</p>
    <Show when={props.action}>{props.action}</Show>
  </div>
);

/** A centred loading line with HeroUI's spinner. */
export const Loading = (props: { label: string }) => (
  <div role="status" class="flex items-center justify-center gap-2 py-16 text-sm text-muted">
    <Spinner />
    {props.label}
  </div>
);

/** HeroUI's spinner around Lucide's loader. */
export const Spinner = (props: { class?: string }) => (
  <Icon of={LoaderCircle} class={["spinner spinner--sm", props.class]} />
);
