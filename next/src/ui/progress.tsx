import { Progress as KProgress } from "@kobalte/core/progress";

/** HeroUI's progress bar on Kobalte; the fill scales by transform so updates never lay out. */
export function Progress(props: { value: number; label: string; class?: string }) {
  return (
    <KProgress value={props.value} class={["progress-bar progress-bar--sm", props.class]}>
      <KProgress.Label class="sr-only">{props.label}</KProgress.Label>
      <KProgress.Track class="progress-bar__track">
        <KProgress.Fill
          class="progress-bar__fill"
          style={{ transform: `scaleX(${props.value / 100})` }}
        />
      </KProgress.Track>
    </KProgress>
  );
}
