import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";

import { useBack } from "../lib/back";

/** A full-screen dialog: focus stays inside, Escape closes it and focus returns to what opened it. */
export function Screen(props: {
  label: string;
  modal?: boolean;
  onClose: () => void;
  class?: string;
  /** Its route opens and closes it, so Back already does. */
  routed?: boolean;
  children: JSX.Element;
}) {
  useBack(
    () => !props.routed,
    () => props.onClose(),
  );
  return (
    <Dialog open modal={props.modal} onOpenChange={(open) => !open && props.onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-label={props.label}
          data-screen
          // Focus the screen itself, so opening shows no focus ring and the phone keyboard stays closed;
          // focus already inside, given in the frame Kobalte waits, stays.
          onOpenAutoFocus={(e: Event) => {
            e.preventDefault();
            const screen = e.currentTarget as HTMLElement;
            if (!screen.contains(document.activeElement)) screen.focus();
          }}
          onInteractOutside={(e: Event) => props.modal === false && e.preventDefault()}
          tabindex="-1"
          class={[
            "fixed inset-0 z-45 flex flex-col bg-background pt-[env(safe-area-inset-top)] text-foreground outline-none",
            props.class,
          ]}
        >
          {props.children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog>
  );
}
