import { desktop } from "../../lib/screen/viewport";
import { Button } from "../buttons/button";
import { SNACKBAR } from "./notice-slot";

/**
 * A notice that stays until answered: a bar under a phone's top bar, and on desktop a snackbar in
 * the toaster. `Later` hides it.
 */
export const UpdateNotice = (props: {
  message: string;
  action: string;
  pending?: boolean;
  onAction: () => void;
  onLater: () => void;
}) => (
  <div
    role="status"
    class={
      desktop()
        ? SNACKBAR
        : "mx-2 mb-1 flex items-center gap-3 nest-bar border-border bg-surface px-3 text-sm [--nest-inset:--spacing(1.5)]"
    }
  >
    <span class="flex-1">{props.message}</span>
    <Button size="sm" variant="tertiary" onClick={() => props.onLater()}>
      Later
    </Button>
    <Button size="sm" pending={props.pending} onClick={() => props.onAction()}>
      {props.action}
    </Button>
  </div>
);
