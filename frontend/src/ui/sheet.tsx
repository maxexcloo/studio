import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { onSettled, Show } from "solid-js";

import { useBack } from "../lib/back";
import { Leave } from "../lib/leave";
import { createSheetMotion } from "../lib/sheet";
import { desktop } from "../lib/viewport";
import { tapOut } from "./backdrop";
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
  /** Focus the first field on phones too, raising the keyboard. */
  keyboard?: boolean;
  /** Its route opens and closes it, so Back already does. */
  routed?: boolean;
};

/** HeroUI's drawer on a Kobalte dialog, moved by Motion: it closes at once and slides out after. */
export function Sheet(props: SheetProps) {
  const dismiss = () => props.onOpenChange(false);
  const motion = createSheetMotion(() => props.snaps ?? [0], dismiss);
  useBack(() => props.open && !props.routed, dismiss);
  const placement = () => (desktop() ? (props.placement ?? "bottom") : "bottom");
  let backdrop: HTMLElement | undefined, frame: HTMLDivElement | undefined;
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Leave nodes={() => [backdrop, frame]} play={motion.exit} />
        <Dialog.Overlay
          ref={[motion.backdrop, (el: HTMLElement) => (backdrop = el), tapOut(() => dismiss())]}
          class="drawer__backdrop drawer__backdrop--opaque top-(--vvtop)! cursor-pointer"
        />
        <Panel
          {...props}
          placement={placement()}
          motion={motion}
          dismiss={dismiss}
          frame={(el) => (frame = el)}
        />
      </Dialog.Portal>
    </Dialog>
  );
}

function Panel(
  props: SheetProps & {
    placement: "bottom" | "right";
    motion: ReturnType<typeof createSheetMotion>;
    dismiss: () => void;
    frame: (el: HTMLDivElement) => void;
  },
) {
  let panel!: HTMLDivElement;
  onSettled(() => {
    props.motion.open();
  });
  return (
    <div
      ref={props.frame}
      class={[
        "drawer__content top-(--vvtop)!",
        `drawer__content--${props.placement}`,
        { "md:justify-center": props.placement === "bottom" },
      ]}
    >
      <Dialog.Content
        ref={[(el: HTMLDivElement) => (panel = el), props.motion.panel]}
        data-placement={props.placement}
        // On phones, focus the panel rather than its first field so the keyboard stays closed, unless
        // asked; focus already inside, given in the frame Kobalte waits, stays.
        onOpenAutoFocus={(e: Event) => {
          e.preventDefault();
          if (panel.contains(document.activeElement)) return;
          (desktop() || props.keyboard
            ? (panel.querySelector<HTMLElement>("textarea, input") ?? panel)
            : panel
          ).focus();
        }}
        class={[
          "drawer__dialog p-0!",
          {
            "max-h-[calc(var(--visual-viewport-height)-2.5rem)]! md:mb-6 md:max-w-xl md:rounded-3xl":
              props.placement === "bottom",
            "h-[calc(var(--visual-viewport-height)-2.5rem)]": props.tall,
          },
        ]}
      >
        <div
          ref={props.motion.handle}
          class="shrink-0 touch-none px-4 pt-2 select-none md:px-5 md:pt-3"
        >
          <Show when={props.placement === "bottom"}>
            <div class="drawer__handle">
              <div data-slot="drawer-handle-bar" />
            </div>
          </Show>
          <div class="drawer__header flex-row! items-center">
            <Dialog.Title class="drawer__heading flex-1 text-lg font-semibold">
              {props.title}
            </Dialog.Title>
            {props.actions}
            <Button variant="ghost" label="Close" class="-mr-2" onClick={() => props.dismiss()}>
              <Icon of={X} />
            </Button>
          </div>
        </div>
        <div
          ref={props.placement === "bottom" ? props.motion.body : undefined}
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
