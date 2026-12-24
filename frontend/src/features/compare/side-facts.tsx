import { Timer } from "lucide";
import { Show } from "solid-js";

import { elapsed } from "../../lib/format";
import { Icon } from "../../ui/icon";
import type { Side } from "./sides";

/** A side's differences from the others and how long its result took, in one truncating line. */
export function SideFacts(props: { side: Side; class: string }) {
  const time = () => props.side.media?.runTime;
  return (
    <Show when={props.side.facts || time()}>
      <span
        class={["flex min-w-0 items-center gap-1 [&_svg]:size-3.5 [&_svg]:shrink-0", props.class]}
      >
        <span class="truncate">{props.side.facts}</span>
        <Show when={time()}>
          {(t) => (
            <span class="flex shrink-0 items-center gap-1" title="Generation Time">
              <Icon of={Timer} />
              {elapsed(t())}
            </span>
          )}
        </Show>
      </span>
    </Show>
  );
}
