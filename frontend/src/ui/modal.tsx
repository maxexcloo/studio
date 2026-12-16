import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { Show } from "solid-js";

import { Leave } from "../lib/leave";
import { Button } from "./button";
import { Icon } from "./icon";
import { backdropped, openFocus, useOverlay } from "./overlay";

const CONTROL =
  "button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

const widths = {
  sm: "w-[min(26rem,calc(100vw-2rem))]",
  md: "w-[min(28rem,calc(100vw-2rem))]",
  lg: "w-[min(30rem,calc(100vw-2rem))]",
  xl: "w-[min(40rem,calc(100vw-2rem))]",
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
  /** Controls beside the close button. */
  actions?: JSX.Element;
  /** A row pinned under the scrolling body. */
  footer?: JSX.Element;
  children: JSX.Element;
}) {
  let overlay: HTMLElement | undefined, frame: HTMLDivElement | undefined;
  const backdrop = useOverlay(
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
          ref={[(el: HTMLElement) => (overlay = el), backdrop]}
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
              {...backdropped}
              onInteractOutside={(e: Event) => props.modal === false && e.preventDefault()}
              // A field marked autofocus, else the first control, usually Close.
              onOpenAutoFocus={openFocus(
                (el) =>
                  el.querySelector<HTMLElement>("[autofocus]") ??
                  el.querySelector<HTMLElement>(CONTROL),
              )}
            >
              <div class="modal__header flex-row! items-center px-6 pt-5 pb-2">
                <Dialog.Title class="modal__heading flex-1 text-lg! font-semibold!">
                  {props.title}
                </Dialog.Title>
                {props.actions}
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
              <div class="modal__body modal__body--scroll-inside flex flex-col text-foreground">
                {props.children}
              </div>
              <Show when={props.footer}>
                <div class="modal__footer border-t border-separator px-6 pt-3 pb-5">
                  {props.footer}
                </div>
              </Show>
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
