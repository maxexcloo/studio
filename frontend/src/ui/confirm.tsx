import type { JSX } from "@solidjs/web";
import { createSignal, onSettled, Show } from "solid-js";

import { tell } from "../lib/host";
import { hosted } from "../lib/viewport";
import { Button } from "./button";
import { DialogFooter, Modal } from "./modal";

/** A consequential action's confirmation, titled with the action, with no question mark. */
type ConfirmProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  action: string;
  danger?: boolean;
  onConfirm: () => void;
  children?: JSX.Element;
};

export const Confirm = hosted ? HostedConfirm : WebConfirm;

/** The app's own alert, but for a question holding controls, which stays the web's. */
function HostedConfirm(props: ConfirmProps) {
  const [controls, setControls] = createSignal(false);
  return (
    <Show
      when={controls()}
      fallback={
        <Show when={props.open}>
          <Ask {...props} onControls={() => setControls(true)} />
        </Show>
      }
    >
      <WebConfirm {...props} />
    </Show>
  );
}

function Ask(props: ConfirmProps & { onControls: () => void }) {
  let words: HTMLDivElement | undefined;
  onSettled(() => {
    if (words!.querySelector("a, button, input, img, video")) return props.onControls();
    const message = [...words!.children]
      .map((el) => el.textContent?.trim())
      .filter(Boolean)
      .join("\n\n");
    void tell("ask", {
      title: props.title,
      message: message || words!.textContent!.trim(),
      action: props.action,
      danger: !!props.danger,
    }).then((yes) => {
      if (yes) props.onConfirm();
      props.onOpenChange(false);
    });
  });
  return (
    <div ref={words} hidden>
      {props.children}
    </div>
  );
}

function WebConfirm(props: ConfirmProps) {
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
