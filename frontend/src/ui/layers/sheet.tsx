import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { createEffect, createSignal, onSettled, Show, untrack } from "solid-js";

import { reducedMotion } from "../../lib/screen/motion";
import { desktop, keyboard } from "../../lib/screen/viewport";
import { Button } from "../buttons/button";
import { Icon } from "../marks/icon";
import { NoticeSlot } from "../notices/notice-slot";
import { holdHeight } from "./held";
import { Modal } from "./modal";
import {
  backdropped,
  closeFocus,
  firstField,
  fromMenu,
  openFocus,
  topOnly,
  useOverlay,
} from "./overlay";
import { createSheetMotion } from "./sheet-motion";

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
  /** At least 20rem where there is room, and never shrinks while open, so a search narrowing its list leaves it be; on the right, a desktop's modal is of fixed height. */
  tall?: boolean;
  /** Of fixed height, for content that fills it: the height it had or, while the keyboard is up, all the room above that. */
  fill?: boolean;
  /** Its content changes at a press, as a wizard's steps: a desktop's modal keeps its top edge, a phone's sheet all the room there is. */
  steps?: boolean;
  /** No title row: the title names it for assistive tech alone. */
  untitled?: boolean;
  /** Its route opens and closes it, so Back already does. */
  routed?: boolean;
  /** Opens again when history returns to the page a link inside it left. */
  reopens?: boolean;
  /** As wide as the composer on desktop, or a wider modal on the right. */
  wide?: boolean;
};

/**
 * A bottom sheet on a Kobalte dialog: stays mounted (`inert`) while sliding out, then unmounts.
 * A right-hand sheet on desktop is a centred modal.
 */
export function Sheet(props: SheetProps) {
  return (
    <Show when={desktop() && props.placement === "right"} fallback={<Drawer {...props} />}>
      <Modal
        open={props.open}
        onOpenChange={props.onOpenChange}
        title={props.title}
        size={props.wide ? "2xl" : "xl"}
        actions={props.actions}
        footer={props.footer}
        routed={props.routed}
        reopens={props.reopens}
        untitled={props.untitled}
        steps={props.steps}
        class={props.tall ? "h-[min(48rem,calc(100dvh-4rem))]" : undefined}
      >
        {props.children}
      </Modal>
    </Show>
  );
}

function Drawer(props: SheetProps) {
  const dismiss = () => props.onOpenChange(false);
  const tap = useOverlay(() => props.open && !props.routed, dismiss, {
    layer: true,
    reopen: untrack(() => props.reopens) ? () => props.onOpenChange(true) : undefined,
  });
  const motion = createSheetMotion(dismiss);
  const [present, setPresent] = createSignal(untrack(() => props.open));
  const [exiting, setExiting] = createSignal(false);
  createEffect(
    () => props.open,
    (open) => {
      if (open) {
        const wasExiting = exiting();
        setExiting(false);
        setPresent(true);
        if (wasExiting && !reducedMotion.matches) motion.open();
        return;
      }
      if (!present()) return;
      if (reducedMotion.matches) {
        setPresent(false);
        return;
      }
      setExiting(true);
      void Promise.allSettled(motion.exit()).then(() => {
        if (!props.open) {
          setPresent(false);
          setExiting(false);
        }
      });
    },
  );
  return (
    <Dialog
      open={props.open}
      preventScroll={desktop()}
      onOpenChange={props.onOpenChange}
      forceMount
    >
      <Show when={present()}>
        <Dialog.Portal>
          <Dialog.Overlay
            ref={[motion.backdrop, tap]}
            inert={exiting()}
            class={[
              "fixed inset-x-0 top-(--vvtop) bottom-0 z-(--z-index-overlay) h-(--visual-viewport-height) w-full cursor-pointer touch-none bg-backdrop",
              { "pointer-events-none": exiting() },
            ]}
          />
          <Panel {...props} motion={motion} dismiss={dismiss} exiting={exiting()} />
        </Dialog.Portal>
      </Show>
    </Dialog>
  );
}

function Panel(
  props: SheetProps & {
    motion: ReturnType<typeof createSheetMotion>;
    dismiss: () => void;
    exiting: boolean;
  },
) {
  let frame: HTMLDivElement | undefined;
  onSettled(() => {
    if (!reducedMotion.matches) props.motion.open();
  });
  return (
    <div
      ref={frame}
      inert={props.exiting}
      class="pointer-events-none fixed inset-x-0 top-(--vvtop) bottom-0 z-(--z-index-overlay) flex h-(--visual-viewport-height) w-full min-w-0 items-end md:justify-center"
    >
      <Dialog.Content
        ref={[
          props.motion.panel,
          fromMenu,
          holdHeight(
            () => !!props.tall,
            () => !!props.fill,
          ),
        ]}
        {...backdropped}
        onInteractOutside={topOnly(() => frame)}
        onCloseAutoFocus={closeFocus}
        onOpenAutoFocus={openFocus(firstField)}
        class={[
          "boxed pointer-events-auto relative flex max-h-[calc(var(--visual-viewport-height)-2.5rem)] w-full flex-col rounded-t-[min(32px,var(--radius-2xl))] bg-overlay shadow-overlay outline-none will-change-transform md:mb-6 md:rounded-3xl",
          { "pointer-events-none": props.exiting },
          props.steps || (props.fill && keyboard())
            ? "h-[calc(var(--visual-viewport-height)-2.5rem)]"
            : props.fill
              ? "h-[min(var(--held),calc(var(--visual-viewport-height)-2.5rem))]"
              : props.tall &&
                "min-h-[min(max(20rem,var(--held,0px)),calc(var(--visual-viewport-height)-2.5rem))]",
          props.wide ? "md:max-w-(--composer-width)" : "md:max-w-xl",
        ]}
      >
        <div
          ref={props.motion.handle}
          class="shrink-0 touch-none px-4 pt-2 select-none md:px-5 md:pt-3"
        >
          {/* Without a title row the bar alone is the handle, so it is taller. */}
          <div class={["flex items-center justify-center pb-2", { "pt-1 pb-3": props.untitled }]}>
            <div class="h-1 w-9 rounded-xs bg-separator" />
          </div>
          <Show
            when={!props.untitled}
            fallback={<Dialog.Title class="sr-only">{props.title}</Dialog.Title>}
          >
            <div class="flex items-center gap-3">
              <NoticeSlot class="flex-1">
                <Dialog.Title class="min-w-0 flex-1 align-middle text-lg font-semibold wrap-break-word text-foreground">
                  {props.title}
                </Dialog.Title>
                {props.actions}
              </NoticeSlot>
              <Button
                variant="ghost"
                label="Close"
                class="-mr-2 shrink-0"
                onClick={() => props.dismiss()}
              >
                <Icon of={X} />
              </Button>
            </div>
          </Show>
        </div>
        {/* The pixel past its end keeps a phone's short body a scroller too: it bounces as a long one does, and iOS doesn't hand the touch to the page beneath. */}
        <div
          ref={props.motion.body}
          class={[
            "relative mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 max-md:after:absolute max-md:after:top-full max-md:after:left-0 max-md:after:size-px pt-[3px] pb-4 text-sm leading-[1.43] text-foreground md:px-5",
            // Loading and empty states centre in its height; longer content scrolls rather than shrinks.
            { "flex flex-col *:shrink-0": props.tall },
          ]}
        >
          {props.children}
        </div>
        <Show when={props.footer}>
          <div class="flex flex-wrap items-center justify-end gap-2 border-t border-separator px-4 pt-3 pb-(--safe-bottom) empty:hidden md:px-5">
            {props.footer}
          </div>
        </Show>
      </Dialog.Content>
    </div>
  );
}
