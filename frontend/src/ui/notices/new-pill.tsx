import { ArrowDown, ArrowUp } from "lucide";
import { Show } from "solid-js";

import { scrolling } from "../../lib/scroll/scrolling";
import { Button } from "../buttons/button";
import { Icon } from "../marks/icon";

/**
 * The one notice that something new arrived, in every screen: a floating pill over a scroller,
 * never in a header, whose press goes to the start of what is new, above (`up`, the default) or
 * below. It hides while anything scrolls and returns once that stops. Place it in a `relative`
 * parent, shown only while what it tells of is still unseen.
 */
export function NewPill(props: {
  count?: number;
  label?: string;
  direction?: "up" | "down";
  /** Over a deck, whose card has a header of its own to stay clear of, below the chips on a phone. */
  deck?: boolean;
  ref?: (el: HTMLElement) => void;
  onClick: () => void;
}) {
  const down = () => props.direction === "down";
  return (
    <Show when={!scrolling()}>
      <Button
        ref={props.ref}
        variant="tertiary"
        size="sm"
        onClick={() => props.onClick()}
        class={[
          "over-pane left-1/2 z-(--layer-raised) max-w-[calc(100%-2rem)] -translate-x-1/2 border border-border shadow-overlay [--button-bg-hover:var(--surface-hover)] [--button-bg:var(--surface)] animate-rise",
          down() ? "bottom-4" : props.deck ? "top-38 md:top-28" : "top-16",
        ]}
      >
        <Icon of={down() ? ArrowDown : ArrowUp} />
        <span class="truncate tabular-nums">
          {props.count !== undefined ? `${props.count} ` : ""}
          {props.label ?? "New"}
        </span>
      </Button>
    </Show>
  );
}
