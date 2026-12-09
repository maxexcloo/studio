import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";

import { Button } from "./button";
import { Icon } from "./icon";

/**
 * HeroUI's modal on a Kobalte dialog, scrolling inside. Kobalte has no entering state, so the
 * container carries HeroUI's `data-entering` from mount and plays the enter animation once.
 */
export function Modal(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  class?: string;
  children: JSX.Element;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay class="modal__backdrop modal__backdrop--opaque" />
        <div class="modal__backdrop pointer-events-none">
          <div class="modal__container" data-entering="true" data-placement="center">
            <Dialog.Content
              class={["modal__dialog modal__dialog--scroll-inside p-0!", props.class]}
              data-placement="center"
            >
              <div class="modal__header flex-row! items-center px-6 pt-5 pb-2">
                <Dialog.Title class="modal__heading flex-1 text-lg! font-semibold!">
                  {props.title}
                </Dialog.Title>
                <Button
                  variant="ghost"
                  label="Close"
                  class="-mr-2"
                  onClick={() => props.onOpenChange(false)}
                >
                  <Icon of={X} />
                </Button>
              </div>
              <div class="modal__body flex flex-col text-foreground">{props.children}</div>
            </Dialog.Content>
          </div>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}
