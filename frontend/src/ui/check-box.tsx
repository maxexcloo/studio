import { Check } from "lucide";
import { Show } from "solid-js";

import { Icon } from "./icon";

/** The one box a choice that turns on and off by itself shows, in menus, pickers and forms; the row or label round it is the control. */
export const CheckBox = (props: { on: boolean }) => (
  <span
    aria-hidden="true"
    class={[
      "flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors duration-(--duration-fast) motion-reduce:transition-none",
      props.on ? "border-transparent bg-accent text-accent-foreground" : "border-muted",
    ]}
  >
    <Show when={props.on}>
      <Icon of={Check} class="size-3" />
    </Show>
  </span>
);
