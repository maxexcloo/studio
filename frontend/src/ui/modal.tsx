import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { Show } from "solid-js";

import { Leave } from "../lib/leave";
import { Button } from "./button";
import { Icon } from "./icon";
import { backdropped, closeFocus, openFocus, topOnly, useOverlay } from "./overlay";

const CONTROL =
  "button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

const widths = {
  sm: "w-[min(26rem,calc(100vw-2rem))]",
  md: "w-[min(28rem,calc(100vw-2rem))]",
  lg: "w-[min(30rem,calc(100vw-2rem))]",
  xl: "w-[min(40rem,calc(100vw-2rem))]",
};

/** Spread over the screen, centring the dialog. */
const BACKDROP =
  "fixed inset-0 z-(--z-index-overlay) flex h-(--visual-viewport-height) w-full items-center justify-center";

/**
 * A centred dialog on Kobalte's, scrolling inside. Kobalte has no entering or exiting state, so the
 * container carries `data-entering` from mount and plays the enter animation once, and once closed
 * its nodes play the exit.
 */
export function Modal(props: {
  open: boolean;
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
    // Mounted while open, not by Kobalte's presence, which would hold the closed dialog until every
    // transition inside it, such as the pressed Close button's, had ended; `Leave` plays its exit.
    <Dialog open={props.open} onOpenChange={props.onOpenChange} forceMount>
      <Show when={props.open}>
        <Dialog.Portal>
          <Leave nodes={() => [overlay, frame]} play={exit} />
          <Dialog.Overlay
            ref={[(el: HTMLElement) => (overlay = el), backdrop]}
            class={[
              BACKDROP,
              "cursor-pointer bg-backdrop data-exiting:animate-[heroui-overlay-fade-out_100ms_var(--ease-out)] motion-reduce:animate-none",
            ]}
          />
          <div ref={frame} class={[BACKDROP, "pointer-events-none"]}>
            <div
              class="pointer-events-none flex h-(--visual-viewport-height) w-full min-w-0 flex-1 flex-col items-center p-4 data-entering:animate-[heroui-overlay-enter-105_250ms_var(--ease-out-quad)] data-exiting:animate-[heroui-overlay-exit_100ms_var(--ease-out-quad)] motion-reduce:animate-none sm:w-fit sm:p-10"
              data-entering="true"
            >
              <Dialog.Content
                class={[
                  "boxed pointer-events-auto relative my-auto flex max-h-full min-h-0 flex-col overflow-clip rounded-[min(32px,var(--radius-3xl))] bg-overlay shadow-overlay outline-none",
                  widths[props.size ?? "md"],
                  props.class,
                ]}
                {...backdropped}
                onInteractOutside={topOnly(() => frame)}
                // A field marked autofocus, else the first control, usually Close.
                onCloseAutoFocus={closeFocus}
                onOpenAutoFocus={openFocus(
                  (el) =>
                    el.querySelector<HTMLElement>("[autofocus]") ??
                    el.querySelector<HTMLElement>(CONTROL),
                )}
              >
                <div class="flex items-center gap-3 px-6 pt-5 pb-2">
                  <Dialog.Title class="flex-1 align-middle text-lg font-semibold text-foreground">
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
                <div class="mt-2 flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-6 pt-[3px] pb-5 text-sm leading-[1.43] text-foreground">
                  {props.children}
                </div>
                <Show when={props.footer}>
                  <div class="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-separator px-6 pt-3 pb-5">
                    {props.footer}
                  </div>
                </Show>
              </Dialog.Content>
            </div>
          </div>
        </Dialog.Portal>
      </Show>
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
