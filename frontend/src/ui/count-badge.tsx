import { badge } from "../lib/format";

/**
 * A control's count, capped at 99+, a small pill on the top-right corner of its centred icon,
 * growing left so it stays inside the control; `danger` marks a failure.
 * Decorative: the control is `relative` and its title carries the detail.
 */
export const CountBadge = (props: { count: number; danger?: boolean }) => (
  <span
    aria-hidden="true"
    data-count={props.danger ? "danger" : ""}
    class={[
      "pointer-events-none absolute top-[calc(50%-0.9375rem)] right-[max(0.125rem,calc(50%-1.125rem))] min-w-3.5 rounded-full px-1 text-center text-[0.5625rem] leading-3.5 font-semibold tabular-nums",
      props.danger ? "bg-danger text-danger-foreground" : "bg-brand text-brand-foreground",
    ]}
  >
    {badge(props.count)}
  </span>
);
