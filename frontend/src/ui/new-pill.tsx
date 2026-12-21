import { ArrowDown, ArrowUp } from "lucide";

import { Button } from "./button";
import { Icon } from "./icon";

/**
 * A floating "N New ↑" over a scroller: new items are off-screen and a tap goes to them, above
 * (`up`, the default) or below. Place it in a `relative` parent.
 */
export function NewPill(props: {
  count: number;
  label?: string;
  direction?: "up" | "down";
  onClick: () => void;
}) {
  const down = () => props.direction === "down";
  return (
    <Button
      variant="tertiary"
      size="sm"
      onClick={() => props.onClick()}
      class={[
        "over-pane left-1/2 z-(--layer-raised) -translate-x-1/2 border border-border shadow-overlay [--button-bg-hover:var(--surface-hover)] [--button-bg:var(--surface)] animate-rise",
        down() ? "bottom-4" : "top-16",
      ]}
    >
      <Icon of={down() ? ArrowDown : ArrowUp} />
      <span class="tabular-nums">
        {props.count} {props.label ?? "New"}
      </span>
    </Button>
  );
}
