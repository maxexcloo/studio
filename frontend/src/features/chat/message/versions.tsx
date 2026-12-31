import { ChevronLeft, ChevronRight } from "lucide";
import { Show } from "solid-js";

import type { ChatVersions } from "../../../api/types.gen";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { useShowVersion } from "../conversation/messages";

/** Previous, "2 of 3" and Next between a message's versions, while it has more than one. */
export function VersionSteps(props: { id: string; versions?: ChatVersions; busy: boolean }) {
  const show = useShowVersion();
  const step = (v: ChatVersions, by: number) => {
    const to = v.ids?.[v.index - 1 + by];
    if (to) show.mutate({ id: props.id, messageId: to });
  };
  return (
    <Show when={props.versions && props.versions.count > 1 && props.versions}>
      {(v) => (
        <div role="group" aria-label="Versions" class="flex items-center">
          <Button
            variant="ghost"
            size="sm"
            label="Previous Version"
            disabled={props.busy || show.isPending || v().index <= 1}
            onClick={() => step(v(), -1)}
          >
            <Icon of={ChevronLeft} />
          </Button>
          <span class="text-xs tabular-nums">
            {v().index} of {v().count}
          </span>
          <Button
            variant="ghost"
            size="sm"
            label="Next Version"
            disabled={props.busy || show.isPending || v().index >= v().count}
            onClick={() => step(v(), 1)}
          >
            <Icon of={ChevronRight} />
          </Button>
        </div>
      )}
    </Show>
  );
}
