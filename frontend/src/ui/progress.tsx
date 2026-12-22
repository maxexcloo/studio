import { Progress as KProgress } from "@kobalte/core/progress";

/** A thin brand-coloured progress bar on Kobalte; the fill scales by transform so updates never lay out. */
export function Progress(props: { value: number; label: string; class?: string }) {
  return (
    <KProgress value={props.value} class={["w-full pt-1", props.class]}>
      <KProgress.Label class="sr-only">{props.label}</KProgress.Label>
      <KProgress.Track class="relative h-1 overflow-hidden rounded-xs bg-default">
        <KProgress.Fill
          class="absolute start-0 top-0 h-full w-full origin-left rounded-xs bg-brand"
          style={{ transform: `scaleX(${props.value / 100})` }}
        />
      </KProgress.Track>
    </KProgress>
  );
}

/**
 * Progress as a ring in the middle of a round control, which is `relative`: the size of the header's
 * avatar, so it stays inside the bar, with the control's icon and badge inside it.
 */
export function ProgressRing(props: { value: number; label: string }) {
  return (
    <KProgress value={props.value} class="pointer-events-none absolute inset-0 m-auto size-8.5">
      <KProgress.Label class="sr-only">{props.label}</KProgress.Label>
      <svg viewBox="0 0 40 40" fill="none" stroke-width="2" class="size-full -rotate-90">
        <circle cx="20" cy="20" r="19" class="stroke-default" />
        <circle
          cx="20"
          cy="20"
          r="19"
          pathLength="100"
          stroke-dasharray={`${props.value} 100`}
          stroke-linecap="round"
          class="stroke-brand"
        />
      </svg>
    </KProgress>
  );
}

/** How full something is, such as a disk: a neutral bar whose fill scales by transform. */
export function Meter(props: { value: number; max: number; label: string; class?: string }) {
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
        class="h-full origin-left rounded-full bg-foreground/70"
        style={{ transform: `scaleX(${ratio()})` }}
      />
    </div>
  );
}
