import { createSignal, Show } from "solid-js";

import { Button } from "../../../ui/buttons/button";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { Editor, type MaskEditor } from "./mask-editor";

/** The mask editor on a picture, starting from `mask`; Use gives what was painted, nothing for none. */
export default function MaskDialog(props: {
  open: boolean;
  /** The picture; none yet asks for one. */
  id?: number;
  mask: string;
  onCancel: () => void;
  onUse: (mask: string) => void;
}) {
  const [editor, setEditor] = createSignal<MaskEditor | undefined>(undefined, { ownedWrite: true });
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onCancel()}
      title="Mask"
      class="w-[min(44rem,calc(100vw-1rem))]"
      footer={
        !!props.id && (
          <DialogFooter
            leading={
              <Show when={props.mask}>
                <Button variant="secondary" onClick={() => props.onUse("")}>
                  Remove
                </Button>
              </Show>
            }
          >
            <Button variant="tertiary" onClick={() => props.onCancel()}>
              Cancel
            </Button>
            <Button disabled={editor()?.busy()} onClick={() => props.onUse(editor()!.take())}>
              Use
            </Button>
          </DialogFooter>
        )
      }
    >
      <Show
        when={props.id}
        fallback={
          <p class="text-sm text-muted">
            Add the picture to edit as the first reference, then paint its mask.
          </p>
        }
      >
        {(id) => <Editor id={id()} mask={props.mask} ref={setEditor} />}
      </Show>
    </Modal>
  );
}
