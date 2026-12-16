import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { onSettled, Show } from "solid-js";

import { Leave } from "../lib/leave";
import { createSheetMotion } from "../lib/sheet";
import { desktop } from "../lib/viewport";
import { Button } from "./button";
import { Icon } from "./icon";
import { Modal } from "./modal";
import { NoticeSlot } from "./notice-slot";
import { backdropped, openFocus, useOverlay } from "./overlay";

type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: JSX.Element;
  footer?: JSX.Element;
  /** Controls beside the close button. */
  actions?: JSX.Element;
  /** Where the panel sits on desktop, right being a centred modal; phones always use a bottom sheet. */
  placement?: "bottom" | "right";
  /** Snap points as fractions of the sheet's height, 0 = fully open. */
  snaps?: number[];
  /** Full height rather than fitting its content. */
  tall?: boolean;
  /** Focus the first field on phones too, raising the keyboard. */
  keyboard?: boolean;
  /** Its route opens and closes it, so Back already does. */
  routed?: boolean;
};

/**
 * HeroUI's drawer on a Kobalte dialog, moved by Motion: it closes at once and slides out after. A
 * right-hand sheet on desktop is a modal.
 */
export function Sheet(props: SheetProps) {
  return (
    <Show when={desktop() && props.placement === "right"} fallback={<Drawer {...props} />}>
      <Modal
        open={props.open}
        onOpenChange={props.onOpenChange}
        title={props.title}
        size="xl"
        actions={props.actions}
        footer={props.footer}
        class={props.tall ? "h-[min(48rem,calc(100dvh-4rem))]" : undefined}
      >
        <div class="px-6 pb-5">{props.children}</div>
      </Modal>
    </Show>
  );
}

function Drawer(props: SheetProps) {
  const dismiss = () => props.onOpenChange(false);
  const tap = useOverlay(() => props.open && !props.routed, dismiss);
  const motion = createSheetMotion(() => props.snaps ?? [0], dismiss);
  let backdrop: HTMLElement | undefined, frame: HTMLDivElement | undefined;
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Leave nodes={() => [backdrop, frame]} play={motion.exit} />
        <Dialog.Overlay
          ref={[motion.backdrop, (el: HTMLElement) => (backdrop = el), tap]}
          class="drawer__backdrop drawer__backdrop--opaque top-(--vvtop)! cursor-pointer"
        />
        <Panel {...props} motion={motion} dismiss={dismiss} frame={(el) => (frame = el)} />
      </Dialog.Portal>
    </Dialog>
  );
}

function Panel(
  props: SheetProps & {
    motion: ReturnType<typeof createSheetMotion>;
    dismiss: () => void;
    frame: (el: HTMLDivElement) => void;
  },
) {
  onSettled(() => {
    props.motion.open();
  });
  return (
    <div
      ref={props.frame}
      class="drawer__content drawer__content--bottom top-(--vvtop)! md:justify-center"
    >
      <Dialog.Content
        ref={props.motion.panel}
        data-placement="bottom"
        {...backdropped}
        // On phones the panel rather than its first field, so the keyboard stays closed, unless asked.
        onOpenAutoFocus={openFocus((panel) =>
          desktop() || props.keyboard ? panel.querySelector<HTMLElement>("textarea, input") : null,
        )}
        class={[
          "drawer__dialog p-0!",
          "max-h-[calc(var(--visual-viewport-height)-2.5rem)]! md:mb-6 md:max-w-xl md:rounded-3xl",
          { "h-[calc(var(--visual-viewport-height)-2.5rem)]": props.tall },
        ]}
      >
        <div
          ref={props.motion.handle}
          class="shrink-0 touch-none px-4 pt-2 select-none md:px-5 md:pt-3"
        >
          <div class="drawer__handle">
            <div data-slot="drawer-handle-bar" />
          </div>
          <div class="drawer__header flex-row! items-center">
            <NoticeSlot class="flex-1">
              <Dialog.Title class="drawer__heading flex-1 text-lg font-semibold">
                {props.title}
              </Dialog.Title>
              {props.actions}
            </NoticeSlot>
            <Button variant="ghost" label="Close" class="-mr-2" onClick={() => props.dismiss()}>
              <Icon of={X} />
            </Button>
          </div>
        </div>
        <div
          ref={props.motion.body}
          class="drawer__body mx-0 mt-1 px-4 pb-4 text-foreground md:px-5"
        >
          {props.children}
        </div>
        <Show when={props.footer}>
          <div class="drawer__footer mt-0! border-t border-separator px-4 pt-3 pb-(--safe-bottom) md:px-5">
            {props.footer}
          </div>
        </Show>
      </Dialog.Content>
    </div>
  );
}
