import { createEffect, createSignal, Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { findFault } from "../../../queries/media/media";
import { Button } from "../../../ui/buttons/button";
import { TextArea, TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Editor, type MaskEditor } from "../../composer/mask/mask-editor";
import { type Fix, fixOpen, setFixOpen } from "./dialogs";

/**
 * Fix This: the person names a fault, the vision model marks where it is and writes the
 * instruction that puts it right, and Fix repairs what is marked. The mask and the words can both be put right first,
 * or done by hand where nothing was found, as the model can be wrong.
 */
export function FixThis(props: { item: StoreMedia; run: (fix: Fix) => Promise<boolean> }) {
  const [editor, setEditor] = createSignal<MaskEditor | undefined>(undefined, { ownedWrite: true });
  const [fault, setFault] = createSignal("");
  const [repair, setRepair] = createSignal("");
  const [unmarked, setUnmarked] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  // Each opening starts afresh.
  createEffect(fixOpen, (open) => {
    if (!open) return;
    setFault("");
    setRepair("");
    setUnmarked(false);
  });
  const find = () => {
    const named = fault().trim(),
      { id } = props.item;
    if (!named || !editor() || editor()!.busy()) return;
    setUnmarked(false);
    void editor()!.find("Finding the Place…", async (signal) => {
      const found = await findFault(id, named, signal);
      if (found.repair) setRepair(found.repair);
      if (!found.area) throw new Error(`${found.reason}. Paint the place instead.`);
      return found.area;
    });
  };
  const fix = async () => {
    const mask = editor()!.take();
    if (!mask) return void setUnmarked(true);
    setSending(true);
    const sent = await props.run({ prompt: repair().trim(), mask, fault: fault().trim() });
    setSending(false);
    if (sent) setFixOpen(false);
  };
  return (
    <Modal
      open={fixOpen()}
      onOpenChange={setFixOpen}
      title="Fix This"
      class="w-[min(44rem,calc(100vw-1rem))]"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => setFixOpen(false)}>
            Cancel
          </Button>
          <Button
            disabled={!repair().trim() || !editor() || editor()!.busy() || sending()}
            onClick={() => void fix()}
          >
            Fix
          </Button>
        </DialogFooter>
      }
    >
      {/* The picture leaves room for both fields, so all there is to check shows at once. */}
      <div class="space-y-3 [--mask-height:max(14rem,calc(100vh-33rem))]">
        <form
          class="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            find();
          }}
        >
          <TextField
            label="What's Wrong"
            value={fault()}
            onChange={setFault}
            maxLength={500}
            enterkeyhint="search"
            placeholder="The hand on the pan has six fingers"
          />
          <Button
            type="submit"
            variant="secondary"
            title="Marks where it is, for you to check."
            disabled={!fault().trim() || !editor() || editor()!.busy()}
          >
            Find
          </Button>
        </form>
        <Editor id={props.item.id} mask="" ref={setEditor} />
        <Show when={unmarked()}>
          <ErrorMessage>Paint the place to fix first.</ErrorMessage>
        </Show>
        <TextArea
          label="What to Change"
          value={repair()}
          onChange={setRepair}
          maxLength={2000}
          placeholder="Redraw the hand on the pan with four fingers and a thumb. Keep everything else as it is."
        />
      </div>
    </Modal>
  );
}
