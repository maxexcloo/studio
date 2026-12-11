import { badge } from "../lib/format";

/**
 * A control's count, capped at 99+, on the top right of its centred icon; `danger` marks a failure.
 * Decorative: the control is `relative` and its title carries the detail.
 */
export const CountBadge = (props: { count: number; danger?: boolean }) => (
  <span
    aria-hidden="true"
    class={[
      "pointer-events-none absolute top-[calc(50%-1rem)] left-[calc(50%+0.25rem)] min-w-4 rounded-full px-1 text-center text-[0.625rem] leading-4 font-semibold tabular-nums",
      props.danger ? "bg-danger text-danger-foreground" : "bg-foreground text-background",
    ]}
  >
    {badge(props.count)}
  </span>
);
