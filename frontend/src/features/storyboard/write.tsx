import { createSignal, Show } from "solid-js";

import { count } from "../../lib/values/format";
import { Button } from "../../ui/buttons/button";
import { Stepper } from "../../ui/fields/stepper";
import { DialogFooter, Modal } from "../../ui/layers/modal";

/** Write Shots: how many the text model writes from the brief, in place of any there are. */
export function WriteShots(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** How many shots the new ones replace. */
  has: number;
  onWrite: (count: number) => void;
}) {
  const [shots, setShots] = createSignal(6);
  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Write Shots"
      size="sm"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant={props.has ? "danger" : "primary"}
            onClick={() => {
              props.onOpenChange(false);
              props.onWrite(shots());
            }}
          >
            {props.has ? "Replace" : "Write"}
          </Button>
        </DialogFooter>
      }
    >
      <div class="space-y-4">
        <Stepper
          label="Shots"
          value={shots()}
          min={1}
          max={20}
          onChange={(n) => setShots(Math.round(n))}
        />
        <Show when={props.has}>
          {(has) => (
            <p class="text-sm text-muted">
              {has() === 1
                ? "The shot here now is deleted for good."
                : `The ${count(has(), "shot")} here now are deleted for good.`}
            </p>
          )}
        </Show>
      </div>
    </Modal>
  );
}
