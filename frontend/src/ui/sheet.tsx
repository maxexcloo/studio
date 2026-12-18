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
import { backdropped, closeFocus, openFocus, topOnly, useOverlay } from "./overlay";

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
  /** Full height rather than fitting its content. */
  tall?: boolean;
  /** No title row: the title names it for assistive tech alone. */
  untitled?: boolean;
  /** Its route opens and closes it, so Back already does. */
  routed?: boolean;
};

/**
 * A bottom sheet on a Kobalte dialog, moved by Motion: it closes at once and slides out after. A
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
        {props.children}
      </Modal>
    </Show>
  );
}

function Drawer(props: SheetProps) {
  const dismiss = () => props.onOpenChange(false);
  const tap = useOverlay(() => props.open && !props.routed, dismiss);
  const motion = createSheetMotion(dismiss);
  let backdrop: HTMLElement | undefined, frame: HTMLDivElement | undefined;
  return (
    // Mounted while open, as Modal is.
    <Dialog open={props.open} onOpenChange={props.onOpenChange} forceMount>
      <Show when={props.open}>
        <Dialog.Portal>
          <Leave nodes={() => [backdrop, frame]} play={motion.exit} />
          <Dialog.Overlay
            ref={[motion.backdrop, (el: HTMLElement) => (backdrop = el), tap]}
            class="fixed inset-x-0 top-(--vvtop) bottom-0 z-(--z-index-overlay) h-(--visual-viewport-height) w-full cursor-pointer bg-backdrop"
          />
          <Panel {...props} motion={motion} dismiss={dismiss} frame={(el) => (frame = el)} />
        </Dialog.Portal>
      </Show>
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
  let frame: HTMLDivElement | undefined;
  onSettled(() => {
    props.motion.open();
  });
  return (
    <div
      ref={[props.frame, (el: HTMLDivElement) => (frame = el)]}
      class="pointer-events-none fixed inset-x-0 top-(--vvtop) bottom-0 z-(--z-index-overlay) flex h-(--visual-viewport-height) w-full min-w-0 items-end md:justify-center"
    >
      <Dialog.Content
        ref={props.motion.panel}
        {...backdropped}
        onInteractOutside={topOnly(() => frame)}
        // On phones the panel rather than its first field, so the keyboard stays closed.
        onCloseAutoFocus={closeFocus}
        onOpenAutoFocus={openFocus((panel) =>
          desktop() ? panel.querySelector<HTMLElement>("textarea, input") : null,
        )}
        class={[
          "boxed pointer-events-auto relative flex max-h-[calc(var(--visual-viewport-height)-2.5rem)] w-full flex-col rounded-t-[min(32px,var(--radius-2xl))] bg-overlay shadow-overlay outline-none will-change-transform md:mb-6 md:max-w-xl md:rounded-3xl",
          { "h-[calc(var(--visual-viewport-height)-2.5rem)]": props.tall },
        ]}
      >
        <div
          ref={props.motion.handle}
          class="shrink-0 touch-none px-4 pt-2 select-none md:px-5 md:pt-3"
        >
          <div class="flex items-center justify-center pb-2">
            <div class="h-1 w-9 rounded-xs bg-separator" />
          </div>
          <Show
            when={!props.untitled}
            fallback={<Dialog.Title class="sr-only">{props.title}</Dialog.Title>}
          >
            <div class="flex items-center gap-3">
              <NoticeSlot class="flex-1">
                <Dialog.Title class="flex-1 align-middle text-lg font-semibold text-foreground">
                  {props.title}
                </Dialog.Title>
                {props.actions}
              </NoticeSlot>
              <Button variant="ghost" label="Close" class="-mr-2" onClick={() => props.dismiss()}>
                <Icon of={X} />
              </Button>
            </div>
          </Show>
        </div>
        <div
          ref={props.motion.body}
          class="mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-[3px] pb-4 text-sm leading-[1.43] text-foreground md:px-5"
        >
          {props.children}
        </div>
        <Show when={props.footer}>
          <div class="flex flex-wrap items-center justify-end gap-2 border-t border-separator px-4 pt-3 pb-(--safe-bottom) md:px-5">
            {props.footer}
          </div>
        </Show>
      </Dialog.Content>
    </div>
  );
}
