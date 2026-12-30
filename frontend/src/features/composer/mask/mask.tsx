import { SquareDashed } from "lucide";
import { createEffect, createSignal, lazy, Loading, Show, useContext } from "solid-js";

import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { CompactChips } from "../../../ui/pickers/picker-chip";
import { useCurrent } from "../draft/current";
import { draft, updateDraft } from "../draft/draft";
import { maskAsked, setMaskAsked } from "./mask-ask";

const MaskDialog = lazy(() => import("./mask-dialog"));

/**
 * The Mask chip: paint where an inpaint model may change the picture. It shows only on a model
 * that takes a mask.
 */
export function MaskChip() {
  const { current } = useCurrent();
  const [open, setOpen] = createSignal(false);
  const [mounted, setMounted] = createSignal(false);
  const compact = useContext(CompactChips);
  const offered = () => !!current()?.caps.inpaint;
  const name = () => (draft().mask ? "Edit Mask" : "Paint Mask");
  const show = () => {
    setMounted(true);
    setOpen(true);
  };
  // Opened by Paint Mask…, closing without a mask undoes what opening it did.
  let cancel: (() => void) | undefined;
  createEffect(
    () => offered() && maskAsked(),
    (asked) => {
      if (!asked) return;
      cancel = asked;
      setMaskAsked(undefined);
      show();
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
        onClick={show}
        class="shrink-0 gap-1.5 [&_svg]:size-4"
      >
        <Icon of={SquareDashed} />
        <Show when={!compact()}>{name()}</Show>
      </Button>
      <Show when={mounted()}>
        <Loading fallback={null}>
          <MaskDialog
            open={open()}
            id={draft().references[0]}
            mask={draft().mask}
            onCancel={shut}
            onUse={done}
          />
        </Loading>
      </Show>
    </Show>
  );
}
