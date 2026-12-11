import { Minus, Plus } from "lucide";

import { ActionButton } from "../../ui/action-bar";
import { Icon } from "../../ui/icon";
import { zoom, type zoomShortcuts } from "./slides";

/** Desktop zoom: out, the current size (which returns to Fit) and in; phones pinch. */
export function ZoomControls(props: { by: ReturnType<typeof zoomShortcuts> }) {
  return (
    <div class="pointer-events-auto ml-auto flex items-center rounded-full bg-chrome p-1 text-white">
      <ActionButton label="Zoom Out" onClick={() => props.by[1].run()}>
        <Icon of={Minus} />
      </ActionButton>
      <ActionButton
        label="Fit"
        class="w-16! text-sm tabular-nums"
        onClick={() => props.by[2].run()}
      >
        {Math.round(zoom() * 100)}%
      </ActionButton>
      <ActionButton label="Zoom In" onClick={() => props.by[0].run()}>
        <Icon of={Plus} />
      </ActionButton>
    </div>
  );
}
