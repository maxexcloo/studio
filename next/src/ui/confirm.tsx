import type { JSX } from "@solidjs/web";

import { Button } from "./button";
import { DialogFooter, Modal } from "./modal";

/** A consequential action's confirmation, titled with the action, with no question mark. */
export function Confirm(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  action: string;
  danger?: boolean;
  onConfirm: () => void;
  children?: JSX.Element;
}) {
  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.title}
      class="w-[min(26rem,calc(100vw-2rem))]"
    >
      <div class="space-y-4 px-6 pb-5 text-sm text-muted">
        {props.children}
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant={props.danger ? "danger" : "primary"}
            onClick={() => {
              props.onConfirm();
              props.onOpenChange(false);
            }}
          >
            {props.action}
          </Button>
        </DialogFooter>
      </div>
    </Modal>
  );
}
