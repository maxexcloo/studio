import { X } from "lucide";

import { Icon } from "./icon";

/** The × that ends a removable chip, such as a filter; `class` sizes it to its chip. */
export const RemoveButton = (props: { label: string; onRemove: () => void; class: string }) => (
  <button
    type="button"
    aria-label={props.label}
    title={props.label}
    // Keeps focus where it was, as in the search field a token sits in.
    onPointerDown={(e) => e.preventDefault()}
    onClick={() => props.onRemove()}
    class={[
      "grid shrink-0 touch-target cursor-pointer place-items-center rounded-[inherit] text-muted outline-none hover:text-foreground focus-visible:status-focused",
      props.class,
    ]}
  >
    <Icon of={X} class="size-3.5" />
  </button>
);
