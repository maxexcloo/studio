import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { createEffect, untrack } from "solid-js";

import { useBack } from "../lib/back";
import { fadeOut } from "../theme/motion";
import { closeFocus, openFocus } from "./overlay";

/** Fades out the topmost screen, then runs `done`, which closes it. */
export const closeScreen = (done: () => void) =>
  fadeOut([[...document.querySelectorAll("[data-screen]")].at(-1)], done);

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
  /** Its own address while open, such as "/browse/civitai", which a link opens it from. */
  address?: string;
  /** Opens it again when history returns to the page a link inside it left. */
  onReopen?: () => void;
  /** Names what a routed screen shows: stepping back onto another of them shows it again. */
  place?: string;
  children: JSX.Element;
}) {
  let content: HTMLElement | undefined;
  // Escape, and Back where it takes one, fade it out before it closes, as `closeScreen` does from inside.
  const close = () => fadeOut([content], props.onClose);
  useBack(
    () => !props.routed,
    close,
    () => props.address,
    untrack(() => props.onReopen),
  );
  // A close that leaves it mounted, as a step back onto another of its places, shows it again.
  createEffect(
    () => props.place,
    () => {
      if (!content?.inert) return;
      content.inert = false;
      content.style.opacity = "";
    },
  );
  return (
    <Dialog
      open
      modal={props.modal}
      preventScroll={props.preventScroll}
      onOpenChange={(open) => !open && close()}
    >
      <Dialog.Portal>
        <Dialog.Content
          ref={content}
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
