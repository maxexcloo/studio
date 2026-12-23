import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

/**
 * One line of a tile's caption in two parts: what it is at the left, and a time, length or count
 * at the right. Each cuts short on its own, the left one first, so the line never runs together.
 */
export const CaptionLine = (props: {
  left?: JSX.Element;
  right?: JSX.Element;
  class?: JSX.ClassValue;
}) => (
  <span class={["flex min-w-0 items-baseline gap-2", props.class]}>
    <span class="min-w-0 flex-1 truncate">{props.left}</span>
    <Show when={props.right}>
      <span class="flex max-w-3/5 shrink-0 items-center gap-2 truncate tabular-nums [&_svg]:size-3">
        {props.right}
      </span>
    </Show>
  </span>
);
