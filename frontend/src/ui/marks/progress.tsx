/** A thin brand-coloured progress bar; the fill scales by transform so updates never lay out. */
export function Progress(props: { value: number; label: string; class?: string }) {
  return (
    <div
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={props.value}
      class={["w-full pt-1", props.class]}
    >
      <div class="relative h-1 overflow-hidden rounded-xs bg-foreground/15">
        <div
          class="absolute start-0 top-0 h-full w-full origin-left rounded-xs bg-brand transition-transform duration-(--duration-settle) ease-(--ease-out)"
          style={{ transform: `scaleX(${props.value / 100})` }}
        />
      </div>
    </div>
  );
}

/**
 * Progress as a ring in the middle of a round control, which is `relative`: the header avatar's
 * circle, its stroke inside the edge, with the control's icon and badge inside it. A button gives
 * its icons margins and a size, which the ring's drawing takes none of. Its fill eases to
 * each new value; while there is none to show (a model loading, work that reports no progress) an
 * arc turns instead.
 */
export function ProgressRing(props: { value: number; label: string }) {
  const unknown = () => props.value <= 0;
  return (
    <div
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={unknown() ? undefined : props.value}
      class="pointer-events-none absolute inset-0 m-auto size-8.5"
    >
      <svg
        viewBox="0 0 40 40"
        fill="none"
        stroke-width="2"
        class={["m-0 size-full", unknown() ? "spinner-spin" : "-rotate-90"]}
      >
        <circle cx="20" cy="20" r="19" class="stroke-default" />
        <circle
          cx="20"
          cy="20"
          r="19"
          pathLength="100"
          stroke-linecap="round"
          class="stroke-brand transition-[stroke-dasharray] duration-(--duration-settle) ease-(--ease-smooth)"
          style={{ "stroke-dasharray": `${unknown() ? 25 : props.value} 100` }}
        />
      </svg>
    </div>
  );
}

/** The fill of a meter by how near full it is. */
export const METER_TONES = {
  default: "bg-foreground/70",
  warning: "bg-warning",
  danger: "bg-danger",
} as const;

/** How full something is, such as a disk or GPU: a bar whose fill scales by transform. */
export function Meter(props: {
  value: number;
  max: number;
  label: string;
  tone?: keyof typeof METER_TONES;
  class?: string;
}) {
  const ratio = () => (props.max > 0 ? Math.min(1, Math.max(0, props.value / props.max)) : 0);
  return (
    <div
      role="meter"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={props.max}
      aria-valuenow={props.value}
      class={["h-1.5 overflow-hidden rounded-full bg-default", props.class]}
    >
      <div
        class={[
          "h-full origin-left rounded-full transition-transform duration-(--duration-settle) ease-(--ease-out)",
          METER_TONES[props.tone ?? "default"],
        ]}
        style={{ transform: `scaleX(${ratio()})` }}
      />
    </div>
  );
}
