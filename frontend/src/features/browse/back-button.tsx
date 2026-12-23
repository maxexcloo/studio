import { ArrowLeft } from "lucide";

import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";

/** Back along a browser's own trail: always there, so nothing moves once there is somewhere to go back to. */
export const BackButton = (props: { steps: number; onBack: () => void }) => (
  <Button
    variant="ghost"
    label="Back"
    class="shrink-0"
    disabled={!props.steps}
    onClick={() => props.onBack()}
  >
    <Icon of={ArrowLeft} />
  </Button>
);
