import type { JSX } from "@solidjs/web";
import { SlidersHorizontal } from "lucide";
import { Show } from "solid-js";

import { Button } from "./button";
import { CountBadge } from "./count-badge";
import { Icon } from "./icon";
import { Popup } from "./popup";

/** The Filters button and its panel: every choice in view, applied as made, with no footer. */
export function FilterPopup(props: {
  active: number;
  children: JSX.Element;
  class?: string;
  disabled?: boolean;
}) {
  return (
    <Popup
      title="Filters"
      class={props.class ?? "w-96"}
      placement="bottom-end"
      trigger={(p) => (
        <Button
          {...p}
          variant={props.active ? "secondary" : "ghost"}
          label="Filters"
          class="relative"
          disabled={props.disabled}
        >
          <Icon of={SlidersHorizontal} />
          <Show when={props.active}>
            <CountBadge count={props.active} />
          </Show>
        </Button>
      )}
    >
      {() => props.children}
    </Popup>
  );
}
