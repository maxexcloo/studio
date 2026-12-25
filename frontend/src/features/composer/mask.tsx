import { SquareDashed } from "lucide";
import { createEffect, createSignal, Show, useContext } from "solid-js";

import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { CompactChips } from "../../ui/picker-chip";
import { draft, updateDraft } from "./draft";
import { maskAsked, setMaskAsked } from "./mask-ask";
import MaskDialog from "./mask-dialog";
import { useCurrent } from "./submit";

/**
 * The Mask chip: paint where an inpaint model may change the picture. It shows only on a model
 * that takes a mask.
 */
export function MaskChip() {
  const { current } = useCurrent();
  const [open, setOpen] = createSignal(false);
  const compact = useContext(CompactChips);
  const offered = () => !!current()?.caps.inpaint;
  const name = () => (draft().mask ? "Edit Mask" : "Paint Mask");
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
      <MaskDialog
        open={open()}
        id={draft().references[0]}
        mask={draft().mask}
        onCancel={shut}
        onUse={done}
      />
    </Show>
  );
}
