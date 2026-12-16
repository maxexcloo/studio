import { SquareDashed } from "lucide";
import { createSignal, Show, useContext } from "solid-js";

import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { CompactChips } from "./chip";
import { draft } from "./draft";
import { Editor } from "./mask-editor";

/** The Mask chip for inpaint models: paint where the model may change the picture. */
export function MaskChip() {
  const [open, setOpen] = createSignal(false);
  const compact = useContext(CompactChips);
  const name = () => (draft().mask ? "Edit Mask" : "Paint Mask");
  return (
    <>
      <Button
        size="sm"
        variant={draft().mask ? "accent" : "secondary"}
        label={compact() ? name() : undefined}
        onClick={() => setOpen(true)}
        class="shrink-0 gap-1.5 [&_svg]:size-4"
      >
        <Icon of={SquareDashed} />
        <Show when={!compact()}>{name()}</Show>
      </Button>
      <Modal
        open={open()}
        onOpenChange={setOpen}
        title="Mask"
        class="w-[min(44rem,calc(100vw-1rem))]"
      >
        <Show
          when={draft().references[0]}
          fallback={
            <p class="px-6 pb-6 text-sm text-muted">
              Add the picture to edit as the first reference, then paint its mask.
            </p>
          }
        >
          {(id) => <Editor id={id()} onDone={() => setOpen(false)} />}
        </Show>
      </Modal>
    </>
  );
}
