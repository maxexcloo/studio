import { SquareDashed } from "lucide";
import { createEffect, createSignal, Show, useContext } from "solid-js";

import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { CompactChips } from "./chip";
import { composer, draft, updateDraft } from "./draft";
import { maskAsked, setMaskAsked } from "./mask-ask";
import { Editor, type MaskEditor } from "./mask-editor";
import { ModelTakers } from "./model-chip";
import { useCurrent } from "./submit";

/**
 * The Mask chip: paint where an inpaint model may change the picture. With a picture to edit on a
 * model that takes no mask, it offers the models that do.
 */
export function MaskChip() {
  const { current, list } = useCurrent();
  const [open, setOpen] = createSignal(false);
  const [editor, setEditor] = createSignal<MaskEditor>();
  const compact = useContext(CompactChips);
  const inpaints = () => !!current()?.caps.inpaint;
  const offered = () =>
    inpaints() ||
    (composer.kind === "image" && !!draft().references[0] && list().some((p) => p.caps.inpaint));
  const name = () => (draft().mask ? "Edit Mask" : "Paint Mask");
  const editing = () => inpaints() && !!draft().references[0];
  // Opened by Paint Mask…, closing without a mask undoes what opening it did.
  let cancel: (() => void) | undefined;
  createEffect(
    () => offered() && maskAsked(),
    (asked) => {
      if (!asked) return;
      cancel = asked;
      setMaskAsked(undefined);
      setOpen(true);
    },
  );
  const shut = () => {
    setOpen(false);
    const undo = cancel;
    cancel = undefined;
    undo?.();
  };
  const done = (mask: string) => {
    cancel = undefined;
    updateDraft({ mask });
    setOpen(false);
  };
  return (
    <Show when={offered()}>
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
        onOpenChange={(o) => (o ? setOpen(true) : shut())}
        title="Mask"
        class="w-[min(44rem,calc(100vw-1rem))]"
        footer={
          editing() && (
            <DialogFooter>
              <Show when={draft().mask}>
                <Button variant="secondary" onClick={() => done("")}>
                  Remove Mask
                </Button>
              </Show>
              <Button variant="tertiary" onClick={shut}>
                Cancel
              </Button>
              <Button disabled={editor()?.busy()} onClick={() => done(editor()!.take())}>
                Use Mask
              </Button>
            </DialogFooter>
          )
        }
      >
        <Show
          when={inpaints()}
          fallback={<ModelTakers what="a mask" takes={(p) => !!p.caps.inpaint} />}
        >
          <Show
            when={draft().references[0]}
            fallback={
              <p class="text-sm text-muted">
                Add the picture to edit as the first reference, then paint its mask.
              </p>
            }
          >
            {(id) => <Editor id={id()} ref={setEditor} />}
          </Show>
        </Show>
      </Modal>
    </Show>
  );
}
