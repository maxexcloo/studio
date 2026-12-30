import { Minus, Plus } from "lucide";
import { lazy, Loading } from "solid-js";

import { columnRange } from "../../lib/screen/columns";
import { Button } from "../buttons/button";
import { Icon } from "../marks/icon";

// The slider's widget stays out of what every page loads first.
const Slider = lazy(() => import("../fields/slider").then((m) => ({ default: m.Slider })));

/** Zoom Out, a slider and Zoom In over a grid's columns; zooming in shows fewer. */
export function Zoom(props: {
  columns: number;
  onChange: (columns: number) => void;
  class?: string;
}) {
  const [fewest, most] = [() => columnRange()[0], () => columnRange()[1]];
  return (
    <div class={["flex shrink-0 items-center gap-1", props.class]}>
      <Button
        variant="ghost"
        label="Zoom Out"
        disabled={props.columns === most()}
        onClick={() => props.onChange(props.columns + 1)}
      >
        <Icon of={Minus} />
      </Button>
      <Loading fallback={<span class="w-20 grow" />}>
        <Slider
          label="Zoom"
          hideLabel
          class="w-20 grow"
          min={fewest()}
          max={most()}
          value={fewest() + most() - props.columns}
          onChange={(i) => props.onChange(fewest() + most() - i)}
          format={(i) => `${fewest() + most() - i} Columns`}
        />
      </Loading>
      <Button
        variant="ghost"
        label="Zoom In"
        disabled={props.columns === fewest()}
        onClick={() => props.onChange(props.columns - 1)}
      >
        <Icon of={Plus} />
      </Button>
    </div>
  );
}
