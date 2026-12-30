import { Slider as KSlider } from "@kobalte/core/slider";
import { createSignal, Show } from "solid-js";

import { UseDefault } from "../rows/row";

export function Slider(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  /** One line under the label on what it does, as a setting's row carries. */
  hint?: string;
  /** Keeps the label for assistive tech only, for a compact control. */
  hideLabel?: boolean;
  class?: string;
  format?: (v: number) => string;
  /** Makes the value a number field: its arrow keys nudge by this much, ten times it with Shift. */
  typed?: number;
  /** The default, marked beside a typed value and restored by a double click on the track. */
  initial?: number;
  /** Given while the value differs from its setting's default, `Use Default` beside it puts it back. */
  onDefault?: () => void;
}) {
  const label = () => (
    <KSlider.Label data-slot="label" class={props.hideLabel ? "sr-only" : "slider__label"}>
      {props.label}
    </KSlider.Label>
  );
  return (
    <KSlider
      value={[props.value]}
      onChange={(v) => props.onChange(v[0])}
      minValue={props.min}
      maxValue={props.max}
      step={props.step ?? 1}
      getValueLabel={(v) => (props.format ?? String)(v.values[0])}
      class={["slider", props.class]}
    >
      <Show when={props.hint} fallback={label()}>
        <div class="min-w-0 [grid-area:label]">
          {label()}
          <KSlider.Description class="text-xs text-muted">{props.hint}</KSlider.Description>
        </div>
      </Show>
      <Show
        when={props.typed}
        fallback={
          <Show
            when={props.onDefault}
            fallback={<KSlider.ValueLabel class={props.hideLabel ? "sr-only" : "slider__output"} />}
          >
            <span class="slider__output flex items-center gap-2">
              <UseDefault onDefault={props.onDefault} />
              <KSlider.ValueLabel />
            </span>
          </Show>
        }
      >
        {(fine) => <Typed {...props} fine={fine()} />}
      </Show>
      <KSlider.Track
        class="slider__track"
        onDblClick={() => props.initial !== undefined && props.onChange(props.initial)}
      >
        <KSlider.Fill class="slider__fill" />
        <KSlider.Thumb class="slider__thumb" />
      </KSlider.Track>
    </KSlider>
  );
}

/** A slider's value as a field in the value's place, committing on blur or Enter within the slider's bounds. */
function Typed(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  fine: number;
  initial?: number;
}) {
  const digits = () => (String(props.fine).split(".")[1] ?? "").length;
  // What is being typed, until it commits.
  const [text, setText] = createSignal<string>();
  const commit = (v: number) => {
    setText(undefined);
    const next = Math.min(props.max, Math.max(props.min, Number(v.toFixed(digits()))));
    if (!Number.isNaN(next) && next !== props.value) props.onChange(next);
  };
  const typed = () => commit(text()?.trim() ? Number(text()) : props.value);
  return (
    <span class="slider__output flex items-center gap-1">
      <input
        aria-label={props.label}
        // A phone's decimal keypad has no minus sign.
        inputmode={props.min < 0 ? "text" : "decimal"}
        autocomplete="off"
        value={text() ?? props.value.toFixed(digits())}
        onInput={(e) => setText(e.currentTarget.value)}
        onBlur={typed}
        onKeyDown={(e) => {
          if (e.key === "Enter") return typed();
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          commit(props.value + props.fine * (e.shiftKey ? 10 : 1) * (e.key === "ArrowUp" ? 1 : -1));
        }}
        class="w-14 rounded-field bg-field px-1 text-right text-base text-field-foreground tabular-nums outline-none focus:status-focused-field md:text-sm"
      />
      <Show when={props.value === props.initial}>
        <span>· Default</span>
      </Show>
    </span>
  );
}
