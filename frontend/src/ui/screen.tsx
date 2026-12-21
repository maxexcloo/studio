import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";

import { closeFocus, openFocus, useOverlay } from "./overlay";

/** A full-screen dialog: focus stays inside, Escape closes it and focus returns to what opened it. */
export function Screen(props: {
  label: string;
  modal?: boolean;
  /** Off where the screen scrolls with the window, which the dialog would otherwise hold still. */
  preventScroll?: boolean;
  onClose: () => void;
  class?: string;
  /** Its route opens and closes it, so Back already does. */
  routed?: boolean;
  /** Its own address while open, such as "?civitai", which a link opens it from. */
  address?: string;
  children: JSX.Element;
}) {
  useOverlay(
    () => !props.routed,
    () => props.onClose(),
    () => props.address,
  );
  return (
    <Dialog
      open
      modal={props.modal}
      preventScroll={props.preventScroll}
      onOpenChange={(open) => !open && props.onClose()}
    >
      <Dialog.Portal>
        <Dialog.Content
          aria-label={props.label}
          data-screen
          onCloseAutoFocus={closeFocus}
          onOpenAutoFocus={openFocus()}
          onInteractOutside={(e: Event) => props.modal === false && e.preventDefault()}
          tabindex="-1"
          class={[
            "fixed inset-y-0 inset-x-(--content-inset) z-(--layer-screen) flex flex-col bg-background pt-[env(safe-area-inset-top)] text-foreground outline-none animate-view-enter",
            props.class,
          ]}
        >
          {props.children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}
