import type { JSX } from "@solidjs/web";

import { host } from "../lib/host";
import { Button } from "./button";
import { DialogFooter, Modal } from "./modal";

export type ConfirmProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  action: string;
  danger?: boolean;
  onConfirm: () => void;
  children?: JSX.Element;
};

/** A consequential action's confirmation, titled with the action, with no question mark. */
export const Confirm = (props: ConfirmProps) =>
  host ? host.HostedConfirm(props) : WebConfirm(props);

export function WebConfirm(props: ConfirmProps) {
  return (
    <Modal
      open={props.open}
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
