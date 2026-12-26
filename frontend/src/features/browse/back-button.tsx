import { ArrowLeft } from "lucide";
import { Show } from "solid-js";

import { useBack } from "../../lib/back";
import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";

/** One address gone through, whose history entry Back takes before leaving Browse. */
export function Step(props: { back: () => void }) {
  useBack(
    () => true,
    () => props.back(),
  );
  return null;
}

/**
 * Back along a browser's own trail: always there on desktop, so nothing moves once there is somewhere
 * to go back to; a phone's narrow toolbar shows it only then.
 */
export const BackButton = (props: { steps: number; onBack: () => void }) => (
  <Show when={desktop() || props.steps}>
    <Button
      variant="ghost"
      label="Back"
      class="shrink-0"
      disabled={!props.steps}
      onClick={() => props.onBack()}
    >
      <Icon of={ArrowLeft} />
    </Button>
  </Show>
);
