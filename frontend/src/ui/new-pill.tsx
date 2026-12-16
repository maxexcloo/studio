import { ArrowUp } from "lucide";

import { Icon } from "./icon";

/** A floating "N New ↑" over a scroller: new items are off-screen and a tap goes to them. Place it in a `relative` parent. */
export function NewPill(props: { count: number; label?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={() => props.onClick()}
      class="over-pane top-16 left-1/2 z-20 flex h-9 -translate-x-1/2 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-sm font-medium shadow-(--overlay-shadow) pointer-coarse:h-11"
      style={{ animation: "rise 250ms var(--ease-spring)" }}
    >
      <Icon of={ArrowUp} />
      {props.count} {props.label ?? "New"}
    </button>
  );
}
