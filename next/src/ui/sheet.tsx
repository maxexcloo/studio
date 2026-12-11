import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { onSettled, Show } from "solid-js";

import { createSheetMotion } from "../lib/sheet";
import { desktop } from "../lib/viewport";
import { Button } from "./button";
import { Icon } from "./icon";

type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: JSX.Element;
  footer?: JSX.Element;
  /** Controls beside the close button. */
  actions?: JSX.Element;
  /** Where the panel sits on desktop; phones always use a bottom sheet. */
  placement?: "bottom" | "right";
  /** Snap points as fractions of the sheet's height, 0 = fully open. */
  snaps?: number[];
  /** Full height rather than fitting its content. */
  tall?: boolean;
};

/** HeroUI's drawer on a Kobalte dialog, moved by Motion: it animates out before it closes. */
export function Sheet(props: SheetProps) {
  const motion = createSheetMotion(
    () => props.snaps ?? [0],
    () => dismiss(),
  );
  let closing = false;
  const dismiss = () => {
    if (closing) return;
    closing = true;
    return motion.close().then(() => {
      closing = false;
      props.onOpenChange(false);
    });
  };
  const placement = () => (desktop() ? (props.placement ?? "bottom") : "bottom");
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => (open ? props.onOpenChange(true) : dismiss())}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          ref={motion.backdrop}
          class="drawer__backdrop drawer__backdrop--opaque top-(--vvtop)!"
        />
        <Panel {...props} placement={placement()} motion={motion} dismiss={dismiss} />
      </Dialog.Portal>
    </Dialog>
  );
}

function Panel(
  props: SheetProps & {
    placement: "bottom" | "right";
    motion: ReturnType<typeof createSheetMotion>;
    dismiss: () => void;
  },
) {
  let panel!: HTMLDivElement;
  onSettled(() => {
    props.motion.open();
  });
  return (
    <div
      // A native listener, since iOS sends no click for a tap on a non-interactive element unless the element itself listens and has a pointer cursor.
      ref={(el) => el.addEventListener("click", (e) => e.target === el && props.dismiss())}
      class={[
        "drawer__content top-(--vvtop)! cursor-pointer",
        `drawer__content--${props.placement}`,
        { "md:justify-center": props.placement === "bottom" },
      ]}
    >
      <Dialog.Content
        ref={[(el: HTMLDivElement) => (panel = el), props.motion.panel, props.motion.body]}
        data-placement={props.placement}
        // On phones, focus the panel rather than its first field so the keyboard stays closed.
        onOpenAutoFocus={(e: Event) => {
          e.preventDefault();
          (desktop()
            ? (panel.querySelector<HTMLElement>("textarea, input") ?? panel)
            : panel
          ).focus();
        }}
        class={[
          "drawer__dialog cursor-auto p-0!",
          {
            "max-h-[calc(var(--visual-viewport-height)-2.5rem)]! md:mb-6 md:max-w-xl md:rounded-3xl":
              props.placement === "bottom",
            "h-[calc(var(--visual-viewport-height)-2.5rem)]": props.tall,
          },
        ]}
      >
        <div ref={props.motion.handle} class="shrink-0 touch-none px-4 pt-2 md:px-5 md:pt-3">
          <Show when={props.placement === "bottom"}>
            <div class="drawer__handle">
              <div data-slot="drawer-handle-bar" />
            </div>
          </Show>
          <div class="drawer__header flex-row! items-center">
            <Dialog.Title class="drawer__heading flex-1 text-[17px] md:text-base">
              {props.title}
            </Dialog.Title>
            {props.actions}
            <Button variant="ghost" label="Close" class="-mr-2" onClick={() => props.dismiss()}>
              <Icon of={X} />
            </Button>
          </div>
        </div>
        <div class="drawer__body mx-0 mt-1 px-4 pb-4 text-foreground md:px-5">{props.children}</div>
        <Show when={props.footer}>
          <div class="drawer__footer mt-0! border-t border-separator px-4 pt-3 pb-(--safe-bottom) md:px-5">
            {props.footer}
          </div>
        </Show>
      </Dialog.Content>
    </div>
  );
}
