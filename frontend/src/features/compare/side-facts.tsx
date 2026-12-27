import { Timer } from "lucide";
import { Show } from "solid-js";

import { elapsed } from "../../lib/format";
import { Icon } from "../../ui/icon";
import type { Side } from "./sides";

/** A side's differences from the others and how long its result took. */
export function SideFacts(props: { side: Side; class: string; timeOnly?: boolean }) {
  const time = () => props.side.media?.runTime;
  const facts = () => (props.timeOnly ? undefined : props.side.facts);
  return (
    <Show when={facts() || time()}>
      <span
        class={["flex min-w-0 items-center gap-1 [&_svg]:size-3.5 [&_svg]:shrink-0", props.class]}
      >
        <Show when={facts()}>{(text) => <span class="truncate">{text()}</span>}</Show>
        <Show when={time()}>
          {(t) => (
            <span class="flex shrink-0 items-center gap-1 tabular-nums" title="Generation Time">
              <Icon of={Timer} />
              {elapsed(t())}
            </span>
          )}
        </Show>
      </span>
    </Show>
  );
}
