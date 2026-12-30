import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";

import { Button } from "../buttons/button";
import { DialogFooter, Modal } from "../layers/modal";

/**
 * A consequential action's confirmation, titled with the action, with no question mark. It shuts
 * before it acts: a request holds every write not yet shown until it is answered, this one's closing
 * included.
 */
export function Confirm<T = true>(props: {
  /** What it asks about, open while there is one; `onConfirm` is given it, as it is gone by then. */
  open: T | false | undefined;
  onOpenChange: (open: boolean) => void;
  title: string;
  action: string;
  danger?: boolean;
  onConfirm: (of: T) => void;
  children?: JSX.Element;
}) {
  return (
    <Modal
      open={!!props.open}
      onOpenChange={props.onOpenChange}
      title={props.title}
      size="sm"
      required
      top
    >
      <div class="space-y-4 text-sm text-muted">
        {/* An element of its own, as bare text gets no space before the buttons. */}
        <div class="empty:hidden">{props.children}</div>
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant={props.danger ? "danger" : "primary"}
            onClick={() => {
              const { onConfirm, open } = props;
              props.onOpenChange(false);
              flush();
              if (open) onConfirm(open);
            }}
          >
            {props.action}
          </Button>
        </DialogFooter>
      </div>
    </Modal>
  );
}
