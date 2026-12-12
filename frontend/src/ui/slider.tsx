import { Slider as KSlider } from "@kobalte/core/slider";

export function Slider(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  /** Keeps the label for assistive tech only, for a compact control. */
  hideLabel?: boolean;
  class?: string;
  format?: (v: number) => string;
}) {
  return (
    <KSlider
      value={[props.value]}
      onChange={(v) => props.onChange(v[0])}
      minValue={props.min}
      maxValue={props.max}
      step={props.step ?? 1}
      getValueLabel={(v) => (props.format ?? String)(v.values[0])}
      class={["slider py-1.5", props.class]}
    >
      <KSlider.Label
        data-slot="label"
        class={props.hideLabel ? "sr-only" : "text-base font-normal md:text-sm"}
      >
        {props.label}
      </KSlider.Label>
      <KSlider.ValueLabel class={props.hideLabel ? "sr-only" : "slider__output text-muted"} />
      <KSlider.Track class="slider__track h-1.5 touch-none rounded-full border-0">
        <KSlider.Fill class="slider__fill rounded-full bg-muted" />
        <KSlider.Thumb class="slider__thumb size-4 -translate-y-1/2 rounded-full border border-border bg-background shadow-md after:hidden">
          <KSlider.Input />
        </KSlider.Thumb>
      </KSlider.Track>
    </KSlider>
  );
}
