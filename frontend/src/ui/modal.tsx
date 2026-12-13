import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { Show } from "solid-js";

import { useBack } from "../lib/back";
import { Leave } from "../lib/leave";
import { tapOut } from "./backdrop";
import { Button } from "./button";
import { Icon } from "./icon";

const widths = {
  sm: "w-[min(26rem,calc(100vw-2rem))]",
  md: "w-[min(28rem,calc(100vw-2rem))]",
  lg: "w-[min(30rem,calc(100vw-2rem))]",
};

/**
 * HeroUI's modal on a Kobalte dialog, scrolling inside. Kobalte has no entering or exiting state,
 * so the container carries HeroUI's `data-entering` from mount and plays the enter animation once,
 * and once closed its nodes play HeroUI's exit.
 */
export function Modal(props: {
  open: boolean;
  /** False lets a layer opened over it, such as the viewer, take the keyboard and screen readers. */
  modal?: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  size?: keyof typeof widths;
  /** Without the close button, for a question that must be answered. */
  required?: boolean;
  class?: string;
  children: JSX.Element;
}) {
  let overlay: HTMLElement | undefined, frame: HTMLDivElement | undefined;
  useBack(
    () => props.open,
    () => props.onOpenChange(false),
  );
  const exit = () =>
    [overlay, frame?.firstElementChild as HTMLElement | null].flatMap((el) => {
      if (!el) return [];
      el.removeAttribute("data-entering");
      el.dataset.exiting = "true";
      return el.getAnimations().map((a) => a.finished);
    });
  return (
    <Dialog open={props.open} modal={props.modal} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Leave nodes={() => [overlay, frame]} play={exit} />
        <Dialog.Overlay
          ref={[(el: HTMLElement) => (overlay = el), tapOut(() => props.onOpenChange(false))]}
          class="modal__backdrop modal__backdrop--opaque cursor-pointer"
        />
        <div ref={frame} class="modal__backdrop pointer-events-none">
          <div class="modal__container" data-entering="true" data-placement="center">
            <Dialog.Content
              class={[
                "modal__dialog modal__dialog--scroll-inside p-0!",
                widths[props.size ?? "md"],
                props.class,
              ]}
              data-placement="center"
              onInteractOutside={(e: Event) => props.modal === false && e.preventDefault()}
              // Kobalte focuses the first control, Close, a frame after opening: focus already
              // inside stays, and a field marked autofocus wins.
              onOpenAutoFocus={(e: Event) => {
                const content = e.currentTarget as HTMLElement;
                if (content.contains(document.activeElement)) return e.preventDefault();
                const field = content.querySelector<HTMLElement>("[autofocus]");
                if (!field) return;
                e.preventDefault();
                field.focus();
              }}
            >
              <div class="modal__header flex-row! items-center px-6 pt-5 pb-2">
                <Dialog.Title class="modal__heading flex-1 text-lg! font-semibold!">
                  {props.title}
                </Dialog.Title>
                <Show when={!props.required}>
                  <Button
                    variant="ghost"
                    label="Close"
                    class="-mr-2"
                    onClick={() => props.onOpenChange(false)}
                  >
                    <Icon of={X} />
                  </Button>
                </Show>
              </div>
              <div class="modal__body flex flex-col text-foreground">{props.children}</div>
            </Dialog.Content>
          </div>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}

/** A dialog's one row of actions, right-aligned: secondaries, Cancel, then the primary; `leading` sits at the left edge. */
export const DialogFooter = (props: { children: JSX.Element; leading?: JSX.Element }) => (
  <div class="flex flex-wrap items-center justify-end gap-2">
    <Show when={props.leading}>
      <div class="mr-auto flex gap-2">{props.leading}</div>
    </Show>
    {props.children}
  </div>
);
