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
